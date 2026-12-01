// One supporting document previewed inline for staff (DEV-001 release 5,
// pass 16c).
//
// GET only, at /staff/verification/documents/<resource>/preview: the step-up
// gate first, then the practice-area review's own preview read (the verified
// staff member, the document's metadata under the database's policy, the
// database's own authorization of the exact resource, audited, and the bytes
// checked against the recorded size, digest and type signature). A PNG, JPEG
// or WebP image is served inline and never stored; anything else is not
// found, with nothing about whether the document exists. next.config.ts
// sends the sandboxing, no-sniff, no-framing and same-origin resource
// headers for exactly this path. A failed read writes one log line with the
// fixed outcome only, never an id, an address or bytes.

import { logRequestEvent } from "../../../../../../src/infrastructure/observability/request-log.ts";
import { STAFF_PRACTICE_AREA_SOURCES } from "../../../../../../src/infrastructure/staff/staff-practice-area-adapter.ts";
import { staffDocumentPreview } from "../../../../../../src/presentation/staff-document-preview.ts";
import { steppedUp } from "../../../../../account/gate.ts";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: {
    readonly params: Promise<{ readonly resource: string }>;
  },
): Promise<Response> {
  const { resource } = await context.params;
  const answer = await staffDocumentPreview(
    resource,
    () => steppedUp("staff"),
    STAFF_PRACTICE_AREA_SOURCES,
  );
  if (answer.outcome === "unavailable") {
    await logRequestEvent("warn", "staff_document_preview.unavailable", {
      route: "/staff/verification/documents/[resource]/preview",
      outcome: answer.outcome,
    });
  }
  return answer.response;
}
