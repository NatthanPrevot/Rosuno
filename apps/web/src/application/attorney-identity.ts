// The attorney application's identity step (DEV-001).
//
// A jurisdiction's identity check is configuration, off until staff turn it
// on: which document types it accepts, whether a back side is needed and
// whether a date of birth is asked. The applicant sees the step only for a
// jurisdiction where they hold a licence claim and the check is on. The
// database decides every outcome from the request's own session; nothing the
// browser sends chooses an identity, an attorney or a decision. Files go to
// the private resource store through the shared upload path; the applicant
// opens only their own files, and a date of birth is returned to the
// applicant's own step and the staff package only.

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
  artifactTypeOf,
  bytesOf,
  digestOf,
  resourceOutcomeOf,
  signedAccess,
  storeAndComplete,
  uploadFieldOf,
  type ContentDigest,
  type ProtectedStorage,
  type ResourceCalls,
} from "./protected-resources.ts";
import type { StepUpRequired } from "./session-assurance.ts";
import type { ServerSessionSource } from "./session.ts";

export const IDENTITY_SIDES = Object.freeze(["front", "back"] as const);
export type IdentitySide = (typeof IDENTITY_SIDES)[number];

export const IDENTITY_ITEM_STATES = Object.freeze([
  "draft",
  "submitted",
  "information_requested",
  "accepted",
] as const);
export type IdentityItemState = (typeof IDENTITY_ITEM_STATES)[number];

export type IdentityType = {
  readonly code: string;
  readonly label: string;
  readonly backRequired: boolean;
};

export type IdentityDocument = {
  readonly resourceId: string;
  readonly side: IdentitySide;
};

export type IdentityItem = {
  readonly id: string;
  readonly idType: string;
  readonly dateOfBirth: string | null;
  readonly state: IdentityItemState;
  readonly staffNote: string | null;
  readonly documents: readonly IdentityDocument[];
};

export type IdentityEntry = {
  readonly jurisdictionId: string;
  readonly jurisdictionName: string;
  readonly dateOfBirthRequired: boolean;
  readonly idTypes: readonly IdentityType[];
  readonly item: IdentityItem | null;
};

export const SAVE_IDENTITY_OUTCOMES = Object.freeze([
  "applied",
  "invalid",
  "denied",
  "locked",
] as const);
export const BEGIN_IDENTITY_DOCUMENT_OUTCOMES = Object.freeze([
  "created",
  "invalid",
  "denied",
  "locked",
] as const);
export const RESUBMIT_IDENTITY_OUTCOMES = SAVE_IDENTITY_OUTCOMES;

// The attorney port over one request-scoped client. Each answer is
// { kind: "answer", outcome, value } or { kind: "rejected" | "unreadable" }.
export type IdentityPort = {
  readonly state: () => Promise<unknown>;
  readonly save: (
    jurisdictionId: string,
    idType: string,
    dateOfBirth: string | null,
  ) => Promise<unknown>;
  readonly begin: (start: {
    itemId: string;
    side: IdentitySide;
    mimeType: string;
    byteSize: number;
    contentDigest: string;
  }) => Promise<unknown>;
  readonly resubmit: (itemId: string) => Promise<unknown>;
};

export type IdentitySources = {
  readonly session: ServerSessionSource;
  readonly account: AccountSource;
  readonly port: () => Promise<IdentityPort | null>;
  readonly resources?: () => Promise<ResourceCalls | null>;
  readonly storage?: () => Promise<ProtectedStorage | null>;
  readonly digest?: ContentDigest;
};

export type IdentityActionState =
  | { readonly status: "idle" }
  | {
      readonly status: "outcome";
      readonly result: "saved" | "uploaded" | "sent" | "locked" | "failed";
    }
  | {
      readonly status: "invalid";
      readonly errors: Readonly<Record<string, readonly string[]>>;
    }
  | { readonly status: "download"; readonly url: string }
  | Refusal
  | StepUpRequired;

export const INITIAL_IDENTITY_STATE: IdentityActionState = Object.freeze({
  status: "idle",
});

const outcome = (
  result: "saved" | "uploaded" | "sent" | "locked" | "failed",
): IdentityActionState => Object.freeze({ status: "outcome", result });

const invalid = (field: string, message: string): IdentityActionState =>
  Object.freeze({
    status: "invalid",
    errors: Object.freeze({ [field]: Object.freeze([message]) }),
  });

const FILE_ERROR = "Choose a PDF, PNG or JPEG file of at most 1 MB.";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function field(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  const d = Object.getOwnPropertyDescriptor(value, key);
  return d !== undefined && "value" in d ? d.value : undefined;
}

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length <= max ? value : null;
}

export function readIdentityState(raw: unknown): IdentityEntry[] | null {
  if (!Array.isArray(raw) || raw.length > 50) {
    return null;
  }
  const entries: IdentityEntry[] = [];
  for (const row of raw) {
    const jurisdictionId = field(row, "jurisdiction_id");
    const name = text(field(row, "jurisdiction_name"), 200);
    const types = field(row, "id_types");
    if (!isUuid(jurisdictionId) || name === null || !Array.isArray(types)) {
      return null;
    }
    const idTypes: IdentityType[] = [];
    for (const t of types) {
      const code = text(field(t, "code"), 40);
      const label = text(field(t, "label"), 80);
      if (code === null || label === null) {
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
    const itemRaw = field(row, "item");
    let item: IdentityItem | null = null;
    if (itemRaw !== null && itemRaw !== undefined) {
      const id = field(itemRaw, "id");
      const idType = text(field(itemRaw, "id_type"), 40);
      const state = field(itemRaw, "state");
      const dob = field(itemRaw, "date_of_birth");
      const note = field(itemRaw, "staff_note");
      const docsRaw = field(itemRaw, "documents");
      if (
        !isUuid(id) ||
        idType === null ||
        !(IDENTITY_ITEM_STATES as readonly unknown[]).includes(state) ||
        !Array.isArray(docsRaw)
      ) {
        return null;
      }
      const documents: IdentityDocument[] = [];
      for (const d of docsRaw) {
        const resourceId = field(d, "resource_id");
        const side = field(d, "side");
        if (
          !isUuid(resourceId) ||
          !(IDENTITY_SIDES as readonly unknown[]).includes(side)
        ) {
          return null;
        }
        documents.push(
          Object.freeze({ resourceId, side: side as IdentitySide }),
        );
      }
      item = Object.freeze({
        id,
        idType,
        dateOfBirth: typeof dob === "string" && DATE.test(dob) ? dob : null,
        state: state as IdentityItemState,
        staffNote: typeof note === "string" ? note : null,
        documents: Object.freeze(documents),
      });
    }
    entries.push(
      Object.freeze({
        jurisdictionId,
        jurisdictionName: name,
        dateOfBirthRequired: field(row, "date_of_birth_required") === true,
        idTypes: Object.freeze(idTypes),
        item,
      }),
    );
  }
  return entries;
}

export type IdentityView =
  | { readonly status: "ready"; readonly entries: readonly IdentityEntry[] }
  | Refusal;

async function readyOf(
  sources: IdentitySources,
): Promise<{ port: IdentityPort } | Refusal> {
  const account = await confirmedAccountOf(sources.session, sources.account);
  if (!("accountId" in account)) {
    return account;
  }
  const port = await portFrom(sources.port);
  return port === null ? UNAVAILABLE : { port };
}

async function attempt<T>(call: () => Promise<T>): Promise<T | null> {
  try {
    return await call();
  } catch {
    return null;
  }
}

// The applicant's own identity step: one entry per jurisdiction that asks
// for it. An empty list means the step does not apply.
export async function resolveIdentityStep(
  sources: IdentitySources,
): Promise<IdentityView> {
  try {
    const ready = await readyOf(sources);
    if (!("port" in ready)) {
      return ready;
    }
    const raw = await attempt(() => ready.port.state());
    const entries = raw === null ? null : readIdentityState(raw);
    return entries === null
      ? UNAVAILABLE
      : Object.freeze({ status: "ready", entries });
  } catch {
    return UNAVAILABLE;
  }
}

function single(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  return values.length === 1 && typeof values[0] === "string"
    ? values[0]
    : null;
}

function mapOutcome(
  answer: unknown,
  outcomes: readonly string[],
  ok: "saved" | "uploaded" | "sent",
): IdentityActionState {
  const read = resourceOutcomeOf(answer, outcomes);
  if (read === "rejected" || read === "unknown") {
    return UNAVAILABLE;
  }
  switch (read.outcome) {
    case "applied":
    case "created":
      return outcome(ok);
    case "locked":
      return outcome("locked");
    case "denied":
      return DENIED;
    default:
      return invalid("form", "Check what you entered and try again.");
  }
}

// Saves the document type (and date of birth, where asked) for one
// jurisdiction's identity item.
export async function saveIdentityItem(
  sources: IdentitySources,
  formData: unknown,
): Promise<IdentityActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const jurisdiction = single(formData, "jurisdiction");
    const idType = single(formData, "id_type");
    const dobRaw = single(formData, "date_of_birth");
    if (!isUuid(jurisdiction)) {
      return UNAVAILABLE;
    }
    if (idType === null || idType === "") {
      return invalid("id_type", "Choose a document type.");
    }
    const dob = dobRaw === null || dobRaw === "" ? null : dobRaw;
    if (dob !== null && !DATE.test(dob)) {
      return invalid("date_of_birth", "Enter a valid date.");
    }
    const ready = await readyOf(sources);
    if (!("port" in ready)) {
      return ready;
    }
    return mapOutcome(
      await attempt(() => ready.port.save(jurisdiction, idType, dob)),
      SAVE_IDENTITY_OUTCOMES,
      "saved",
    );
  } catch {
    return UNAVAILABLE;
  }
}

// Uploads one side of the item through the private resource path.
export async function uploadIdentityDocument(
  sources: IdentitySources,
  formData: unknown,
): Promise<IdentityActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const item = single(formData, "item");
    const side = single(formData, "side");
    if (
      !isUuid(item) ||
      !(IDENTITY_SIDES as readonly unknown[]).includes(side)
    ) {
      return UNAVAILABLE;
    }
    const upload = uploadFieldOf(formData, "document");
    if (upload.kind !== "file") {
      return invalid("document", FILE_ERROR);
    }
    const bytes = await bytesOf(upload.file);
    if (bytes === "empty" || bytes === "too-large") {
      return invalid("document", FILE_ERROR);
    }
    const type = artifactTypeOf(bytes);
    if (type === null) {
      return invalid("document", FILE_ERROR);
    }
    const ready = await readyOf(sources);
    if (!("port" in ready)) {
      return ready;
    }
    const calls =
      sources.resources === undefined
        ? null
        : await portFrom(sources.resources);
    const contentDigest =
      sources.digest === undefined
        ? null
        : await digestOf(sources.digest, bytes);
    if (calls === null || contentDigest === null) {
      return UNAVAILABLE;
    }
    const begun = resourceOutcomeOf(
      await attempt(() =>
        ready.port.begin({
          itemId: item,
          side: side as IdentitySide,
          mimeType: type,
          byteSize: bytes.length,
          contentDigest,
        }),
      ),
      BEGIN_IDENTITY_DOCUMENT_OUTCOMES,
    );
    if (begun === "rejected" || begun === "unknown") {
      return UNAVAILABLE;
    }
    switch (begun.outcome) {
      case "created":
        break;
      case "locked":
        return outcome("locked");
      case "denied":
        return DENIED;
      default:
        return invalid("document", FILE_ERROR);
    }
    if (!isUuid(begun.value)) {
      return UNAVAILABLE;
    }
    const storage =
      sources.storage === undefined ? null : await portFrom(sources.storage);
    const completion = await storeAndComplete(
      calls,
      storage,
      begun.value,
      bytes,
      type,
    );
    switch (completion) {
      case "available":
        return outcome("uploaded");
      case "not_editable":
        return outcome("locked");
      case "denied":
        return DENIED;
      case "unknown":
        return UNAVAILABLE;
      default:
        return outcome("failed");
    }
  } catch {
    return UNAVAILABLE;
  }
}

// Sends a corrected item back to staff (only the item; the application stays
// where it is).
export async function resubmitIdentityItem(
  sources: IdentitySources,
  formData: unknown,
): Promise<IdentityActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const item = single(formData, "item");
    if (!isUuid(item)) {
      return UNAVAILABLE;
    }
    const ready = await readyOf(sources);
    if (!("port" in ready)) {
      return ready;
    }
    return mapOutcome(
      await attempt(() => ready.port.resubmit(item)),
      RESUBMIT_IDENTITY_OUTCOMES,
      "sent",
    );
  } catch {
    return UNAVAILABLE;
  }
}

// Opens one of the applicant's own files: the database authorizes the exact
// resource for its owner, then a short-lived address is signed.
export async function openIdentityDocument(
  sources: IdentitySources,
  formData: unknown,
): Promise<IdentityActionState> {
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
      "inline",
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
