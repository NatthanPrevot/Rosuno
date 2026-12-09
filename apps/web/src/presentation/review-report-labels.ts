// The plain words for the reasons an attorney can give when reporting a
// published review (DEV-001). The reasons are fixed codes; no free text is
// taken.

import type { ReportReason } from "../application/review-reports.ts";

export const REPORT_REASON_LABELS: Readonly<Record<ReportReason, string>> =
  Object.freeze({
    inaccurate: "Inaccurate: it describes something that did not happen",
    abusive: "Abusive or inappropriate language",
    not_a_client: "Not from a client of mine",
    confidential: "Reveals confidential information",
    other: "Another reason",
  });
