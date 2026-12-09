// Server-only adapter of the reference catalogs' staff management and the
// authenticator reset (DEV-001 release 6, pass 18c; migrations
// 20261216020000 and 20261216030000; pass 18d, 20261217010000: the reset
// rests on two recorded identity checks, owner decision #52; pass 18g,
// 20261219010000: the phone call-back with its source type and the automated
// email code, owner decision #54, and the replacement link's delivery, owner
// decision #55).
//
// Builds, for one request, the ports of src/application/staff-catalogs.ts:
// each read and each command is one staff function called through the
// request-scoped, unprivileged server client with only its named arguments
// (none carries an actor: the database derives and checks the caller at
// aal2 itself). A table function's rows are reported as they came; a jsonb
// function's value as a document; a command's answer is read strictly
// against that function's own outcomes (textAnswerOf, rowAnswerOf). Every
// call is bounded in time; anything that fails, throws or is too slow is
// unreadable (a read) or unknown (a command).

import { isTimestamp, isUuid } from "../../application/professional-records.ts";
import {
  rowsResultOf,
  UNREADABLE_ROWS,
  withinDeadline,
  type RowsResult,
} from "../../application/professional-identity.ts";
import {
  BEGIN_EMAIL_CHECK_OUTCOMES,
  DELETE_AREA_OUTCOMES,
  DELETE_JURISDICTION_OUTCOMES,
  RENAME_AREA_OUTCOMES,
  RECORD_CHECK_OUTCOMES,
  RENAME_SUBCATEGORY_OUTCOMES,
  RESET_AUTHENTICATOR_OUTCOMES,
  PHONE_CHECK_OUTCOMES,
  REFERENCE_KINDS,
  VERIFY_EMAIL_CODE_OUTCOMES,
  type EmailDestinationKind,
  type PhoneSourceType,
  type RecoveryCheckKind,
  type CatalogReads,
  type CatalogSources,
  type CatalogWrites,
  type DocumentResult,
} from "../../application/staff-catalogs.ts";
import type { CallAnswer } from "../../application/staff-configuration.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";
import { createRecoveryDelivery } from "./recovery-delivery.ts";
import {
  rowAnswerOf,
  STAFF_CONFIGURATION_SOURCES,
  textAnswerOf,
} from "./staff-configuration-adapter.ts";

const UNREADABLE_DOCUMENT: DocumentResult = Object.freeze({
  kind: "unreadable",
});
const UNKNOWN: CallAnswer = Object.freeze({ kind: "unreadable" });

type Answer = { readonly data: unknown; readonly error: unknown };

function documentOf(result: Answer): DocumentResult {
  return result.error === null && result.data !== undefined
    ? Object.freeze({ kind: "document", value: result.data })
    : UNREADABLE_DOCUMENT;
}

export function createCatalogReads(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<CatalogReads | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    const rows = (call: () => PromiseLike<Answer>): Promise<RowsResult> =>
      withinDeadline(
        async () => rowsResultOf(await call()),
        UNREADABLE_ROWS,
        deadlineMs,
      );
    const document = (
      call: () => PromiseLike<Answer>,
    ): Promise<DocumentResult> =>
      withinDeadline(
        async () => documentOf(await call()),
        UNREADABLE_DOCUMENT,
        deadlineMs,
      );
    return Object.freeze({
      overview: () => rows(() => client.rpc("staff_jurisdiction_overview")),
      management: (jurisdictionId: string) =>
        isUuid(jurisdictionId)
          ? document(() =>
              client.rpc("staff_jurisdiction_management", {
                p_jurisdiction_id: jurisdictionId,
              }),
            )
          : Promise.resolve(UNREADABLE_DOCUMENT),
      platformDefaults: () =>
        document(() => client.rpc("staff_platform_defaults_overview")),
      library: () => rows(() => client.rpc("staff_practice_area_library")),
      areaJurisdictions: (areaId: string) =>
        isUuid(areaId)
          ? rows(() =>
              client.rpc("staff_practice_area_jurisdictions", {
                p_practice_area_id: areaId,
              }),
            )
          : Promise.resolve(UNREADABLE_ROWS),
      references: (kind, id) =>
        REFERENCE_KINDS.includes(kind) && isUuid(id)
          ? rows(() =>
              client.rpc("staff_catalog_references", {
                p_kind: kind,
                p_id: id,
              }),
            )
          : Promise.resolve(UNREADABLE_ROWS),
      attorneyAuthenticator: (attorneyId: string) =>
        isUuid(attorneyId)
          ? document(() =>
              client.rpc("staff_attorney_authenticator", {
                p_attorney_id: attorneyId,
              }),
            )
          : Promise.resolve(UNREADABLE_DOCUMENT),
    } satisfies CatalogReads);
  };
}

export function createCatalogWrites(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<CatalogWrites | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    const call = (
      run: () => PromiseLike<unknown>,
      read: (result: unknown) => CallAnswer,
    ): Promise<CallAnswer> =>
      withinDeadline(async () => read(await run()), UNKNOWN, deadlineMs);
    return Object.freeze({
      renamePracticeArea: (areaId: string, name: string) =>
        call(
          () =>
            client.rpc("staff_rename_practice_area", {
              p_practice_area_id: areaId,
              p_name: name,
            }),
          (result) => textAnswerOf(result, RENAME_AREA_OUTCOMES),
        ),
      renameSubcategory: (
        subcategoryId: string,
        expectedUpdatedAt: string,
        name: string,
      ) =>
        isTimestamp(expectedUpdatedAt)
          ? call(
              () =>
                client.rpc("staff_rename_practice_area_subcategory", {
                  p_subcategory_id: subcategoryId,
                  p_expected_updated_at: expectedUpdatedAt,
                  p_name: name,
                }),
              (result) => textAnswerOf(result, RENAME_SUBCATEGORY_OUTCOMES),
            )
          : Promise.resolve(UNKNOWN),
      deletePracticeArea: (areaId: string) =>
        call(
          () =>
            client.rpc("staff_delete_practice_area", {
              p_practice_area_id: areaId,
            }),
          (result) => textAnswerOf(result, DELETE_AREA_OUTCOMES),
        ),
      deleteJurisdiction: (jurisdictionId: string) =>
        call(
          () =>
            client.rpc("staff_delete_jurisdiction", {
              p_jurisdiction_id: jurisdictionId,
            }),
          (result) => textAnswerOf(result, DELETE_JURISDICTION_OUTCOMES),
        ),
      // DEV-001 release 6 (pass 18d; owner decision #52): one identity
      // check, then the reset that names both.
      recordRecoveryCheck: (
        attorneyId: string,
        kind: RecoveryCheckKind,
        contactSource: string,
        contactUsed: string,
        performedAt: string,
        outcome: "succeeded" | "failed",
        notes: string,
      ) =>
        isTimestamp(performedAt)
          ? call(
              () =>
                client.rpc("staff_record_authenticator_recovery_check", {
                  p_attorney_id: attorneyId,
                  p_check_kind: kind,
                  p_contact_source: contactSource,
                  p_contact_used: contactUsed,
                  p_performed_at: performedAt,
                  p_outcome: outcome,
                  p_notes: notes,
                }),
              (result) =>
                rowAnswerOf(result, RECORD_CHECK_OUTCOMES, "check_id"),
            )
          : Promise.resolve(UNKNOWN),
      // DEV-001 release 6 (pass 18g; owner decision #54): the phone
      // call-back with its source type, and the automated email code
      // (opened here; the server's delivery arms and sends it).
      recordPhoneCheck: (
        attorneyId: string,
        sourceType: PhoneSourceType,
        barRecordReference: string | null,
        phone: string | null,
        performedAt: string,
        outcome: "succeeded" | "failed",
        notes: string,
      ) =>
        isTimestamp(performedAt)
          ? call(
              () =>
                client.rpc("staff_record_authenticator_phone_check", {
                  p_attorney_id: attorneyId,
                  p_source_type: sourceType,
                  p_bar_record_reference: barRecordReference,
                  p_phone: phone,
                  p_performed_at: performedAt,
                  p_outcome: outcome,
                  p_notes: notes,
                }),
              (result) => rowAnswerOf(result, PHONE_CHECK_OUTCOMES, "check_id"),
            )
          : Promise.resolve(UNKNOWN),
      beginEmailCheck: (
        attorneyId: string,
        destinationKind: EmailDestinationKind,
        barEmail: string | null,
        barRecordReference: string | null,
      ) =>
        call(
          () =>
            client.rpc("staff_begin_authenticator_email_check", {
              p_attorney_id: attorneyId,
              p_destination_kind: destinationKind,
              p_bar_email: barEmail,
              p_bar_record_reference: barRecordReference,
            }),
          (result) =>
            rowAnswerOf(result, BEGIN_EMAIL_CHECK_OUTCOMES, "challenge_id"),
        ),
      verifyEmailCode: (challengeId: string, code: string) =>
        isUuid(challengeId)
          ? call(
              () =>
                client.rpc("staff_verify_authenticator_email_code", {
                  p_challenge_id: challengeId,
                  p_code: code,
                }),
              (result) =>
                rowAnswerOf(result, VERIFY_EMAIL_CODE_OUTCOMES, "check_id"),
            )
          : Promise.resolve(UNKNOWN),
      resetAuthenticator: (
        attorneyId: string,
        phoneCheckId: string,
        emailCheckId: string,
        policyReference: string,
        reason: string,
      ) =>
        call(
          () =>
            client.rpc("staff_reset_attorney_authenticator_checked", {
              p_attorney_id: attorneyId,
              p_phone_check_id: phoneCheckId,
              p_email_check_id: emailCheckId,
              p_policy_reference: policyReference,
              p_reason: reason,
            }),
          (result) =>
            rowAnswerOf(result, RESET_AUTHENTICATOR_OUTCOMES, "reset_id"),
        ),
    } satisfies CatalogWrites);
  };
}

// The trusted wiring for one request.
export const STAFF_CATALOG_SOURCES: CatalogSources = Object.freeze({
  staff: STAFF_CONFIGURATION_SOURCES,
  reads: createCatalogReads(),
  writes: createCatalogWrites(),
  // DEV-001 release 6 (pass 18g): the email code's and the replacement
  // link's delivery.
  delivery: createRecoveryDelivery(),
});
