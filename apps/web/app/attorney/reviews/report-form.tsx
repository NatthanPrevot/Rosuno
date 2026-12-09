"use client";

// Reporting one of the attorney's own published reviews (DEV-001). One fixed
// reason and an explicit confirmation; no free text is taken. A report asks
// Rosuno's reviewers to look again: it does not remove the review.

import { useActionState } from "react";

import { INITIAL_REPORT_STATE } from "../../../src/application/review-reports.ts";
import {
  Alert,
  Cluster,
  Disclosure,
  SelectField,
  Stack,
  SubmitButton,
} from "../../../src/presentation/design-system.tsx";
import { REPORT_REASON_LABELS } from "../../../src/presentation/review-report-labels.ts";
import { reportReviewAction } from "./report-actions.ts";

export function ReportReviewForm({
  review,
  reported,
}: {
  readonly review: string;
  readonly reported: boolean;
}) {
  const [state, action, pending] = useActionState(
    reportReviewAction,
    INITIAL_REPORT_STATE,
  );
  if (reported || state.status === "reported") {
    return (
      <span className="xs subtle" role="status">
        You reported this review. Rosuno’s reviewers will look at it.
      </span>
    );
  }
  return (
    <Disclosure summary="Report this review">
      <form action={action}>
        <Stack gap="tight">
          {state.status === "idle" ? null : (
            <Alert tone="warning" title="Not reported" role="alert">
              {state.status === "invalid"
                ? "Choose a reason."
                : "The review could not be reported. Try again later."}
            </Alert>
          )}
          <input type="hidden" name="review" value={review} />
          <input type="hidden" name="confirm" value="yes" />
          <SelectField
            id={`report-reason-${review}`}
            name="reason"
            label="Why are you reporting it?"
            hint="Rosuno’s reviewers decide whether to take it down."
            defaultValue=""
            required
          >
            <option value="" disabled>
              Choose a reason
            </option>
            {Object.entries(REPORT_REASON_LABELS).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </SelectField>
          <Cluster>
            <SubmitButton variant="secondary" disabled={pending}>
              Report review
            </SubmitButton>
          </Cluster>
        </Stack>
      </form>
    </Disclosure>
  );
}
