// Server-only booking materials adapter (DEV-001).
//
// Builds the booking materials port for one request through the
// request-scoped, unprivileged server client (the publishable key and the
// request's own cookie session): the client's documents, the attorney's
// materials state, materials and attestation, and the staff disclosure
// switch. Each function is called by its literal name exactly once; no
// privileged credential is used; every call is bounded in time and anything
// that fails or is too slow is reported as unreadable.

import {
  rowsResultOf,
  UNREADABLE_ROWS,
  withinDeadline,
} from "../../application/professional-identity.ts";
import type {
  AttorneyMaterialSources,
  ClientMaterialSources,
  MaterialPort,
  StaffMaterialSources,
} from "../../application/request-materials.ts";
import {
  CLIENT_INTAKE_SOURCES,
  rowAnswerOf,
} from "../client/client-intake-adapter.ts";
import {
  PROTECTED_RESOURCE_CALLS,
  PROTECTED_STORAGE,
  sha256ContentDigest,
} from "../resources/protected-resource-adapter.ts";
import { ATTORNEY_REQUEST_SOURCES } from "../requests/attorney-request-adapter.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../staff/staff-configuration-adapter.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";

const BEGIN_OUTCOMES = Object.freeze([
  "created",
  "invalid",
  "not_found",
  "not_editable",
  "rate_limited",
]);
const ATTEST_OUTCOMES = Object.freeze([
  "attested",
  "unchanged",
  "unavailable",
  "invalid",
  "denied",
]);
const REMOVE_OUTCOMES = Object.freeze([
  "removed",
  "unchanged",
  "not_found",
  "not_editable",
]);
const SWITCH_OUTCOMES = Object.freeze([
  "applied",
  "unchanged",
  "invalid",
  "denied",
]);

function textOf(result: unknown, outcomes: readonly string[]): string {
  const data =
    result !== null && typeof result === "object"
      ? (result as { readonly data?: unknown; readonly error?: unknown })
      : null;
  return data !== null &&
    data.error === null &&
    typeof data.data === "string" &&
    outcomes.includes(data.data)
    ? data.data
    : "unreadable";
}

export function createMaterialPort(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<MaterialPort | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    return Object.freeze({
      documents: (intakeId: string) =>
        withinDeadline(
          async () =>
            rowsResultOf(
              await client.rpc("client_intake_documents", {
                p_intake_id: intakeId,
              }),
            ),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      beginDocument: (start) =>
        withinDeadline(
          async () =>
            rowAnswerOf(
              await client.rpc("intake_document_begin", {
                p_intake_id: start.intakeId,
                p_mime_type: start.mimeType,
                p_byte_size: start.byteSize,
                p_content_digest: start.contentDigest,
              }),
              BEGIN_OUTCOMES,
              "resource_id",
            ),
          { kind: "unreadable" as const },
          deadlineMs,
        ),
      limits: () =>
        withinDeadline(
          async () => rowsResultOf(await client.rpc("intake_document_limits")),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      removeDocument: (resourceId: string) =>
        withinDeadline(
          async () =>
            textOf(
              await client.rpc("intake_document_remove", {
                p_resource_id: resourceId,
              }),
              REMOVE_OUTCOMES,
            ),
          "unreadable",
          deadlineMs,
        ),
      documentPolicy: () =>
        withinDeadline(
          async () =>
            rowsResultOf(await client.rpc("staff_intake_document_policy")),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      setDocumentPolicy: (maxDocuments: number, maxBytes: number) =>
        withinDeadline(
          async () =>
            textOf(
              await client.rpc("staff_set_intake_document_policy", {
                p_max_documents: maxDocuments,
                p_max_bytes: maxBytes,
              }),
              SWITCH_OUTCOMES,
            ),
          "unreadable",
          deadlineMs,
        ),
      state: (requestId: string) =>
        withinDeadline(
          async () =>
            rowsResultOf(
              await client.rpc("attorney_request_materials_state", {
                p_request_id: requestId,
              }),
            ),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      materials: (requestId: string) =>
        withinDeadline(
          async () =>
            rowsResultOf(
              await client.rpc("attorney_request_materials", {
                p_request_id: requestId,
              }),
            ),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      attest: (requestId: string, version: string) =>
        withinDeadline(
          async () =>
            textOf(
              await client.rpc("attorney_attest_request_materials", {
                p_request_id: requestId,
                p_version: version,
              }),
              ATTEST_OUTCOMES,
            ),
          "unreadable",
          deadlineMs,
        ),
      disclosure: () =>
        withinDeadline(
          async () =>
            rowsResultOf(await client.rpc("staff_request_material_disclosure")),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      setDisclosure: (enabled: boolean, version: string | null) =>
        withinDeadline(
          async () =>
            textOf(
              await client.rpc("staff_set_request_material_disclosure", {
                p_enabled: enabled,
                p_version: version,
              }),
              SWITCH_OUTCOMES,
            ),
          "unreadable",
          deadlineMs,
        ),
    } satisfies MaterialPort);
  };
}

const MATERIAL_PORT = createMaterialPort();

export const CLIENT_MATERIAL_SOURCES: ClientMaterialSources = Object.freeze({
  ...CLIENT_INTAKE_SOURCES,
  port: MATERIAL_PORT,
  resources: PROTECTED_RESOURCE_CALLS,
  storage: PROTECTED_STORAGE,
  digest: sha256ContentDigest,
});

export const ATTORNEY_MATERIAL_SOURCES: AttorneyMaterialSources = Object.freeze(
  {
    session: ATTORNEY_REQUEST_SOURCES.session,
    attorney: ATTORNEY_REQUEST_SOURCES.attorney,
    port: MATERIAL_PORT,
    resources: PROTECTED_RESOURCE_CALLS,
    storage: PROTECTED_STORAGE,
  },
);

export const STAFF_MATERIAL_SOURCES: StaffMaterialSources = Object.freeze({
  staff: STAFF_CONFIGURATION_SOURCES,
  port: MATERIAL_PORT,
});
