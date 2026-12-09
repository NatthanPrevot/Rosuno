// Booking materials (DEV-001; the optional written note, voice memo and
// documents of a Talk Now or scheduled booking, and the attorney's access to
// them after accepting the Request).
//
// Provider-neutral. The note and the voice memo exist already; this module
// adds the documents of the booking (PDF, PNG or JPEG kept with the client's
// own Intake exactly as the voice memo is: bytes received and recognized on
// the server, a byte ceiling, a digest, the database's own lifecycle) and the
// attorney's side: after the attorney accepts the Request, and only while the
// platform's disclosure switch is set and the attorney has recorded the
// attestation in force, the attorney reads the note and opens the voice memo
// and the documents. Nothing is disclosed before acceptance. The database
// decides every access again and audits it; here everything is read strictly
// and anything else is "unavailable", never invented. What the attestation
// says and what a conflict check requires are not decided here: only the
// attestation's version code is kept.

import {
  resolveAttorneyWorkspaceAccess,
  type AttorneyPrincipalSource,
} from "./attorney-access.ts";
import {
  verifiedClientIntakeOf,
  type ClientIntakeSources,
} from "./client-intake.ts";
import {
  artifactTypeOf,
  BEGIN_ARTIFACT_OUTCOMES,
  bytesOf,
  digestOf,
  resourceOutcomeOf,
  signedAccess,
  storeAndComplete,
  uploadFieldOf,
  type ContentDigest,
  type ProtectedStorage,
  type ResourceAnswer,
  type ResourceCalls,
  type ResourceKind,
} from "./protected-resources.ts";
import {
  attempt,
  portFrom,
  rowsOf,
  type Refusal,
  type RowsResult,
} from "./professional-identity.ts";
import {
  isTimestamp,
  isUuid,
  readExact,
  readRows,
} from "./professional-records.ts";
import type { ServerSessionSource } from "./session.ts";
import {
  verifiedStaffWith,
  type ConfigurationSources,
} from "./staff-configuration.ts";

// The ceiling no configuration can exceed (the database's own); the limits in
// force are read from the platform's document policy (default 5 and 1 MB).
export const MAX_INTAKE_DOCUMENTS = 20;
export const MAX_DOCUMENT_BYTES = 1_000_000;

export type DocumentLimits = Readonly<{
  maxDocuments: number;
  maxBytes: number;
}>;

export const DEFAULT_DOCUMENT_LIMITS: DocumentLimits = Object.freeze({
  maxDocuments: 5,
  maxBytes: MAX_DOCUMENT_BYTES,
});

const isLimits = (documents: unknown, bytes: unknown): documents is number =>
  Number.isSafeInteger(documents) &&
  (documents as number) >= 1 &&
  (documents as number) <= MAX_INTAKE_DOCUMENTS &&
  Number.isSafeInteger(bytes) &&
  (bytes as number) >= 1 &&
  (bytes as number) <= MAX_DOCUMENT_BYTES;

function readDocumentLimits(
  rows: readonly unknown[] | null,
): DocumentLimits | null {
  if (rows === null || rows.length !== 1) {
    return null;
  }
  const f = readExact(rows[0], ["max_documents", "max_bytes"]);
  const documents = f?.get("max_documents");
  const bytes = f?.get("max_bytes");
  return isLimits(documents, bytes)
    ? Object.freeze({ maxDocuments: documents, maxBytes: bytes as number })
    : null;
}

const MATERIAL_TYPES = Object.freeze([
  "application/pdf",
  "image/png",
  "image/jpeg",
]);
const VERSION = /^[a-z0-9][a-z0-9_.-]{0,31}$/;

const UNAVAILABLE = Object.freeze({ status: "unavailable" } as const);
const NOT_FOUND = Object.freeze({ status: "not-found" } as const);

export type DocumentStart = {
  readonly intakeId: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly contentDigest: string;
};

export type MaterialPort = {
  // client_intake_documents(intake)
  readonly documents: (intakeId: string) => Promise<RowsResult>;
  // intake_document_begin(...)
  readonly beginDocument: (start: DocumentStart) => Promise<ResourceAnswer>;
  // intake_document_limits()
  readonly limits: () => Promise<RowsResult>;
  // intake_document_remove(resource): the text outcome.
  readonly removeDocument: (resourceId: string) => Promise<unknown>;
  // staff_intake_document_policy()
  readonly documentPolicy: () => Promise<RowsResult>;
  // staff_set_intake_document_policy(max_documents, max_bytes): the text
  // outcome.
  readonly setDocumentPolicy: (
    maxDocuments: number,
    maxBytes: number,
  ) => Promise<unknown>;
  // attorney_request_materials_state(request)
  readonly state: (requestId: string) => Promise<RowsResult>;
  // attorney_request_materials(request)
  readonly materials: (requestId: string) => Promise<RowsResult>;
  // attorney_attest_request_materials(request, version): the text outcome.
  readonly attest: (requestId: string, version: string) => Promise<unknown>;
  // staff_request_material_disclosure()
  readonly disclosure: () => Promise<RowsResult>;
  // staff_set_request_material_disclosure(enabled, version): the text outcome.
  readonly setDisclosure: (
    enabled: boolean,
    version: string | null,
  ) => Promise<unknown>;
};

type Shared = {
  readonly port: () => Promise<MaterialPort | null>;
  readonly resources: () => Promise<ResourceCalls | null>;
  readonly storage: () => Promise<ProtectedStorage | null>;
};

export type ClientMaterialSources = ClientIntakeSources &
  Shared & { readonly digest: ContentDigest };

export type AttorneyMaterialSources = Shared & {
  readonly session: ServerSessionSource;
  readonly attorney: AttorneyPrincipalSource;
};

export type StaffMaterialSources = {
  readonly staff: ConfigurationSources;
  readonly port: () => Promise<MaterialPort | null>;
};

const singleValue = (formData: FormData, name: string): string | null => {
  const values = formData.getAll(name);
  return values.length === 1 && typeof values[0] === "string"
    ? values[0]
    : null;
};

// ---------------------------------------------------------------------------
// The client's documents
// ---------------------------------------------------------------------------

export type IntakeDocument = {
  readonly resourceId: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly createdAt: string;
};

const DOCUMENT_COLUMNS = Object.freeze([
  "resource_id",
  "mime_type",
  "byte_size",
  "created_at",
]);

function readDocument(row: unknown): IntakeDocument | null {
  const f = readExact(row, DOCUMENT_COLUMNS);
  const id = f?.get("resource_id");
  const mime = f?.get("mime_type");
  const size = f?.get("byte_size");
  const at = f?.get("created_at");
  const bytes = typeof size === "string" ? Number(size) : size;
  if (
    !isUuid(id) ||
    typeof mime !== "string" ||
    !MATERIAL_TYPES.includes(mime) ||
    !Number.isSafeInteger(bytes) ||
    (bytes as number) < 1 ||
    !isTimestamp(at)
  ) {
    return null;
  }
  return Object.freeze({
    resourceId: id,
    mimeType: mime,
    byteSize: bytes as number,
    createdAt: at,
  });
}

export type IntakeDocumentsView =
  | Refusal
  | typeof NOT_FOUND
  | {
      readonly status: "ready";
      readonly intakeId: string;
      readonly documents: readonly IntakeDocument[];
      // The limits in force (the platform's document policy).
      readonly limits: DocumentLimits;
      // Whether another document can be added now (a draft Intake under the
      // limit).
      readonly open: boolean;
      // Whether documents can still be removed (a draft Intake).
      readonly editable: boolean;
    };

export async function resolveIntakeDocuments(
  sources: ClientMaterialSources,
  intakeId: unknown,
): Promise<IntakeDocumentsView> {
  try {
    const verified = await verifiedClientIntakeOf(sources, intakeId);
    if (!("client" in verified)) {
      return verified;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(() => port.documents(verified.intakeId)));
    if (rows === null || rows.length > MAX_INTAKE_DOCUMENTS) {
      return UNAVAILABLE;
    }
    const documents = readRows(rows, readDocument);
    const limits = readDocumentLimits(rowsOf(await attempt(port.limits)));
    if (documents === null || limits === null) {
      return UNAVAILABLE;
    }
    return Object.freeze({
      status: "ready",
      intakeId: verified.intakeId,
      documents: Object.freeze(documents),
      limits,
      open:
        verified.state === "draft" && documents.length < limits.maxDocuments,
      editable: verified.state === "draft",
    });
  } catch {
    return UNAVAILABLE;
  }
}

export type DocumentActionState =
  | { readonly status: "idle" }
  | { readonly status: "saved" }
  | { readonly status: "removed" }
  | { readonly status: "too-large" }
  | { readonly status: "empty" }
  | { readonly status: "unsupported-format" }
  | { readonly status: "not-editable" }
  | { readonly status: "limit" }
  | { readonly status: "not-found" }
  | { readonly status: "outcome-unknown" }
  | Refusal;

export const INITIAL_DOCUMENT_STATE: DocumentActionState = Object.freeze({
  status: "idle",
});

const fixed = <S extends DocumentActionState["status"]>(status: S) =>
  Object.freeze({ status }) as { readonly status: S };

const BEGIN_DOCUMENT_OUTCOMES = Object.freeze([
  "created",
  "invalid",
  "not_found",
  "not_editable",
  "rate_limited",
] as const);
void BEGIN_ARTIFACT_OUTCOMES;

export async function uploadIntakeDocument(
  sources: ClientMaterialSources,
  formData: unknown,
): Promise<DocumentActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const intakeId = singleValue(formData, "intake");
    if (!isUuid(intakeId)) {
      return fixed("not-found");
    }
    const field = uploadFieldOf(formData, "document");
    if (field.kind === "invalid") {
      return fixed("unsupported-format");
    }
    const verified = await verifiedClientIntakeOf(sources, intakeId);
    if (!("client" in verified)) {
      return verified.status === "not-found" ? fixed("not-found") : verified;
    }
    if (verified.state !== "draft") {
      return fixed("not-editable");
    }
    if (field.kind === "none") {
      return fixed("empty");
    }
    const bytes = await bytesOf(field.file);
    if (bytes === "empty") {
      return fixed("empty");
    }
    if (bytes === "too-large") {
      return fixed("too-large");
    }
    const type = artifactTypeOf(bytes);
    if (type === null) {
      return fixed("unsupported-format");
    }
    const digest = await digestOf(sources.digest, bytes);
    const calls = await portFrom(sources.resources);
    const port = await portFrom(sources.port);
    if (digest === null || calls === null || port === null) {
      return UNAVAILABLE;
    }
    const limits = readDocumentLimits(rowsOf(await attempt(port.limits)));
    if (limits === null) {
      return UNAVAILABLE;
    }
    if (bytes.length > limits.maxBytes) {
      return fixed("too-large");
    }
    const started = resourceOutcomeOf(
      await attempt(() =>
        port.beginDocument(
          Object.freeze({
            intakeId: verified.intakeId,
            mimeType: type,
            byteSize: bytes.length,
            contentDigest: digest,
          }),
        ),
      ),
      BEGIN_DOCUMENT_OUTCOMES,
    );
    if (started === "rejected") {
      return UNAVAILABLE;
    }
    if (started === "unknown") {
      return fixed("outcome-unknown");
    }
    switch (started.outcome) {
      case "created":
        break;
      case "not_found":
        return fixed("not-found");
      case "not_editable":
        return fixed("not-editable");
      case "rate_limited":
        return fixed("limit");
      default:
        return UNAVAILABLE;
    }
    if (!isUuid(started.value)) {
      return fixed("outcome-unknown");
    }
    const storage = await portFrom(sources.storage);
    const completion = await storeAndComplete(
      calls,
      storage,
      started.value,
      bytes,
      type,
    );
    switch (completion) {
      case "available":
        return fixed("saved");
      case "not_editable":
        return fixed("not-editable");
      case "unknown":
        return fixed("outcome-unknown");
      default:
        return UNAVAILABLE;
    }
  } catch {
    return UNAVAILABLE;
  }
}

// The client removes one of their own documents before the matter is sent.
// Nothing is deleted: the database keeps the stored document (record
// retention, legal holds) and only stops listing, counting and disclosing it.
export async function removeIntakeDocument(
  sources: ClientMaterialSources,
  formData: unknown,
): Promise<DocumentActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const resourceId = singleValue(formData, "resource");
    const intakeId = singleValue(formData, "intake");
    if (!isUuid(resourceId) || singleValue(formData, "confirm") !== "yes") {
      return fixed("not-found");
    }
    const verified = await verifiedClientIntakeOf(sources, intakeId);
    if (!("client" in verified)) {
      return verified.status === "not-found" ? fixed("not-found") : verified;
    }
    if (verified.state !== "draft") {
      return fixed("not-editable");
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const outcome = await attempt(() => port.removeDocument(resourceId));
    switch (outcome) {
      case "removed":
      case "unchanged":
        return fixed("removed");
      case "not_editable":
        return fixed("not-editable");
      case "not_found":
        return fixed("not-found");
      default:
        return UNAVAILABLE;
    }
  } catch {
    return UNAVAILABLE;
  }
}

export type MaterialAccessState =
  | { readonly status: "idle" }
  | {
      readonly status: "ready";
      readonly url: string;
    }
  | { readonly status: "not-available" }
  | { readonly status: "held" }
  | { readonly status: "not-found" }
  | Refusal;

export const INITIAL_ACCESS_STATE: MaterialAccessState = Object.freeze({
  status: "idle",
});

function accessState(
  access: Awaited<ReturnType<typeof signedAccess>>,
): MaterialAccessState {
  switch (access.kind) {
    case "url":
      return Object.freeze({ status: "ready", url: access.url });
    case "not-available":
      return Object.freeze({ status: "not-available" });
    case "held":
      return Object.freeze({ status: "held" });
    case "refused":
      return NOT_FOUND;
    default:
      return UNAVAILABLE;
  }
}

// The client opens one of their own documents.
export async function clientDocumentAccess(
  sources: ClientMaterialSources,
  formData: unknown,
): Promise<MaterialAccessState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const resourceId = singleValue(formData, "resource");
    if (!isUuid(resourceId)) {
      return NOT_FOUND;
    }
    const intakeId = singleValue(formData, "intake");
    const verified = await verifiedClientIntakeOf(sources, intakeId);
    if (!("client" in verified)) {
      return verified.status === "not-found" ? NOT_FOUND : verified;
    }
    const calls = await portFrom(sources.resources);
    if (calls === null) {
      return UNAVAILABLE;
    }
    return accessState(
      await signedAccess(
        calls,
        sources.storage,
        resourceId,
        "intake_document",
        "attachment",
      ),
    );
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// The attorney's side
// ---------------------------------------------------------------------------

export type MaterialsState = "locked" | "attestation_required" | "open";

export type RequestMaterial =
  | { readonly kind: "message"; readonly body: string }
  | {
      readonly kind: "voice_memo";
      readonly resourceId: string;
      readonly durationSeconds: number | null;
    }
  | {
      readonly kind: "document";
      readonly resourceId: string;
      readonly mimeType: string;
      readonly byteSize: number;
    };

export type RequestMaterialsView =
  | Refusal
  | typeof NOT_FOUND
  | {
      readonly status: "ready";
      readonly state: MaterialsState;
      readonly version: string | null;
      readonly attestedAt: string | null;
      readonly materials: readonly RequestMaterial[];
    };

const STATE_COLUMNS = Object.freeze([
  "state",
  "attestation_version",
  "attested_at",
]);
const MATERIAL_COLUMNS = Object.freeze([
  "kind",
  "resource_id",
  "mime_type",
  "byte_size",
  "duration_seconds",
  "body",
]);

function readMaterial(row: unknown): RequestMaterial | null {
  const f = readExact(row, MATERIAL_COLUMNS);
  const kind = f?.get("kind");
  const id = f?.get("resource_id");
  const mime = f?.get("mime_type");
  const size = f?.get("byte_size");
  const seconds = f?.get("duration_seconds");
  const body = f?.get("body");
  if (f === null || f === undefined) {
    return null;
  }
  if (kind === "message") {
    return typeof body === "string" && body !== "" && body.length <= 20000
      ? Object.freeze({ kind: "message", body })
      : null;
  }
  const bytes = typeof size === "string" ? Number(size) : size;
  if (!isUuid(id)) {
    return null;
  }
  if (kind === "voice_memo") {
    return Object.freeze({
      kind: "voice_memo",
      resourceId: id,
      durationSeconds:
        Number.isSafeInteger(seconds) && (seconds as number) >= 0
          ? (seconds as number)
          : null,
    });
  }
  if (
    kind === "document" &&
    typeof mime === "string" &&
    MATERIAL_TYPES.includes(mime) &&
    Number.isSafeInteger(bytes) &&
    (bytes as number) >= 1
  ) {
    return Object.freeze({
      kind: "document",
      resourceId: id,
      mimeType: mime,
      byteSize: bytes as number,
    });
  }
  return null;
}

async function admittedAttorney(
  sources: AttorneyMaterialSources,
): Promise<"granted" | Refusal> {
  const access = await resolveAttorneyWorkspaceAccess({
    session: sources.session,
    attorney: sources.attorney,
  });
  return access.status === "granted"
    ? "granted"
    : access.status === "sign-in-required"
      ? Object.freeze({ status: "sign-in-required" } as const)
      : access.status === "denied"
        ? Object.freeze({ status: "denied" } as const)
        : UNAVAILABLE;
}

// The materials of one of the attorney's accepted Requests: the state, and
// the materials only when it is open. No state row (not the attorney's own,
// or not accepted) is not-found.
export async function resolveRequestMaterials(
  sources: AttorneyMaterialSources,
  requestId: unknown,
): Promise<RequestMaterialsView> {
  try {
    if (!isUuid(requestId)) {
      return NOT_FOUND;
    }
    const access = await admittedAttorney(sources);
    if (access !== "granted") {
      return access;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const states = rowsOf(await attempt(() => port.state(requestId)));
    if (states === null || states.length > 1) {
      return UNAVAILABLE;
    }
    if (states.length === 0) {
      return NOT_FOUND;
    }
    const f = readExact(states[0], STATE_COLUMNS);
    const state = f?.get("state");
    const version = f?.get("attestation_version");
    const attestedAt = f?.get("attested_at");
    if (
      state !== "locked" &&
      state !== "attestation_required" &&
      state !== "open"
    ) {
      return UNAVAILABLE;
    }
    if (
      !(
        version === null ||
        (typeof version === "string" && VERSION.test(version))
      ) ||
      !(attestedAt === null || isTimestamp(attestedAt))
    ) {
      return UNAVAILABLE;
    }
    let materials: readonly RequestMaterial[] = [];
    if (state === "open") {
      const rows = rowsOf(await attempt(() => port.materials(requestId)));
      const read = rows === null ? null : readRows(rows, readMaterial);
      if (read === null || read.length > MAX_INTAKE_DOCUMENTS + 2) {
        return UNAVAILABLE;
      }
      materials = Object.freeze(read);
    }
    return Object.freeze({
      status: "ready",
      state,
      version: version as string | null,
      attestedAt: attestedAt as string | null,
      materials,
    });
  } catch {
    return UNAVAILABLE;
  }
}

export type AttestActionState =
  | { readonly status: "idle" }
  | { readonly status: "attested" }
  | { readonly status: "unavailable-now" }
  | { readonly status: "invalid" }
  | Refusal;

export const INITIAL_ATTEST_STATE: AttestActionState = Object.freeze({
  status: "idle",
});

// Records the attestation: the form names the Request, the version shown and
// the attorney's own explicit confirmation.
export async function attestRequestMaterials(
  sources: AttorneyMaterialSources,
  formData: unknown,
): Promise<AttestActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const requestId = singleValue(formData, "request");
    const version = singleValue(formData, "version");
    if (
      !isUuid(requestId) ||
      version === null ||
      !VERSION.test(version) ||
      singleValue(formData, "confirm") !== "yes"
    ) {
      return Object.freeze({ status: "invalid" });
    }
    const access = await admittedAttorney(sources);
    if (access !== "granted") {
      return access;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const outcome = await attempt(() => port.attest(requestId, version));
    if (outcome === "attested" || outcome === "unchanged") {
      return Object.freeze({ status: "attested" });
    }
    return outcome === "unavailable"
      ? Object.freeze({ status: "unavailable-now" })
      : outcome === "denied"
        ? Object.freeze({ status: "denied" })
        : UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  }
}

// The attorney opens one material (the voice memo or a document) of one of
// their accepted Requests: the database authorizes the exact resource and
// audits it (the Request's own materials must be open first).
export async function attorneyMaterialAccess(
  sources: AttorneyMaterialSources,
  formData: unknown,
): Promise<MaterialAccessState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const resourceId = singleValue(formData, "resource");
    const kind = singleValue(formData, "kind");
    const requestId = singleValue(formData, "request");
    if (
      !isUuid(resourceId) ||
      !isUuid(requestId) ||
      (kind !== "voice_memo" && kind !== "intake_document")
    ) {
      return NOT_FOUND;
    }
    const view = await resolveRequestMaterials(sources, requestId);
    if (view.status !== "ready") {
      return view.status === "not-found" ? NOT_FOUND : view;
    }
    const listed = view.materials.some(
      (material) =>
        material.kind !== "message" &&
        material.resourceId === resourceId &&
        (material.kind === "voice_memo") === (kind === "voice_memo"),
    );
    if (!listed) {
      return NOT_FOUND;
    }
    const calls = await portFrom(sources.resources);
    if (calls === null) {
      return UNAVAILABLE;
    }
    return accessState(
      await signedAccess(
        calls,
        sources.storage,
        resourceId,
        kind as ResourceKind,
        kind === "voice_memo" ? "inline" : "attachment",
      ),
    );
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// The disclosure switch (staff)
// ---------------------------------------------------------------------------

export type DisclosureView =
  | Refusal
  | {
      readonly status: "ready";
      readonly enabled: boolean;
      readonly version: string | null;
    };

export async function resolveMaterialDisclosure(
  sources: StaffMaterialSources,
): Promise<DisclosureView> {
  try {
    const staff = await verifiedStaffWith(
      sources.staff,
      "manage_policy_configuration",
    );
    if (!("userId" in staff)) {
      return staff;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(() => port.disclosure()));
    if (rows === null || rows.length !== 1) {
      return UNAVAILABLE;
    }
    const f = readExact(rows[0], [
      "enabled",
      "attestation_version",
      "changed_at",
    ]);
    const enabled = f?.get("enabled");
    const version = f?.get("attestation_version");
    if (
      typeof enabled !== "boolean" ||
      !(
        version === null ||
        (typeof version === "string" && VERSION.test(version))
      ) ||
      !isTimestamp(f?.get("changed_at"))
    ) {
      return UNAVAILABLE;
    }
    return Object.freeze({
      status: "ready",
      enabled,
      version: version as string | null,
    });
  } catch {
    return UNAVAILABLE;
  }
}

export type DisclosureActionState =
  | { readonly status: "idle" }
  | { readonly status: "applied" | "unchanged" | "invalid" }
  | Refusal;

export const INITIAL_DISCLOSURE_STATE: DisclosureActionState = Object.freeze({
  status: "idle",
});

export async function setMaterialDisclosure(
  sources: StaffMaterialSources,
  formData: unknown,
): Promise<DisclosureActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const mode = singleValue(formData, "mode");
    const version = singleValue(formData, "version");
    const enabled = mode === "enable";
    if (
      (mode !== "enable" && mode !== "disable") ||
      (enabled && (version === null || !VERSION.test(version)))
    ) {
      return Object.freeze({ status: "invalid" });
    }
    const staff = await verifiedStaffWith(
      sources.staff,
      "manage_policy_configuration",
    );
    if (!("userId" in staff)) {
      return staff;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const outcome = await attempt(() =>
      port.setDisclosure(enabled, enabled ? version : null),
    );
    return outcome === "applied" ||
      outcome === "unchanged" ||
      outcome === "invalid"
      ? Object.freeze({ status: outcome })
      : outcome === "denied"
        ? Object.freeze({ status: "denied" })
        : UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// The document policy (staff)
// ---------------------------------------------------------------------------

export type DocumentPolicyView =
  | Refusal
  | {
      readonly status: "ready";
      readonly limits: DocumentLimits;
    };

export async function resolveDocumentPolicy(
  sources: StaffMaterialSources,
): Promise<DocumentPolicyView> {
  try {
    const staff = await verifiedStaffWith(
      sources.staff,
      "manage_policy_configuration",
    );
    if (!("userId" in staff)) {
      return staff;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(() => port.documentPolicy()));
    if (rows === null || rows.length !== 1) {
      return UNAVAILABLE;
    }
    const f = readExact(rows[0], ["max_documents", "max_bytes", "changed_at"]);
    const documents = f?.get("max_documents");
    const bytes = f?.get("max_bytes");
    if (!isLimits(documents, bytes) || !isTimestamp(f?.get("changed_at"))) {
      return UNAVAILABLE;
    }
    return Object.freeze({
      status: "ready",
      limits: Object.freeze({
        maxDocuments: documents,
        maxBytes: bytes as number,
      }),
    });
  } catch {
    return UNAVAILABLE;
  }
}

export type DocumentPolicyActionState =
  | { readonly status: "idle" }
  | { readonly status: "applied" | "unchanged" | "invalid" }
  | Refusal;

export const INITIAL_DOCUMENT_POLICY_STATE: DocumentPolicyActionState =
  Object.freeze({ status: "idle" });

const wholeNumber = (value: string | null): number | null =>
  value !== null && /^[0-9]{1,8}$/.test(value) ? Number(value) : null;

export async function setDocumentPolicy(
  sources: StaffMaterialSources,
  formData: unknown,
): Promise<DocumentPolicyActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const documents = wholeNumber(singleValue(formData, "maxDocuments"));
    const kilobytes = wholeNumber(singleValue(formData, "maxKilobytes"));
    if (
      documents === null ||
      kilobytes === null ||
      documents < 1 ||
      documents > MAX_INTAKE_DOCUMENTS ||
      kilobytes < 1 ||
      kilobytes * 1000 > MAX_DOCUMENT_BYTES
    ) {
      return Object.freeze({ status: "invalid" });
    }
    const staff = await verifiedStaffWith(
      sources.staff,
      "manage_policy_configuration",
    );
    if (!("userId" in staff)) {
      return staff;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const outcome = await attempt(() =>
      port.setDocumentPolicy(documents, kilobytes * 1000),
    );
    return outcome === "applied" ||
      outcome === "unchanged" ||
      outcome === "invalid"
      ? Object.freeze({ status: outcome })
      : outcome === "denied"
        ? Object.freeze({ status: "denied" })
        : UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  }
}
