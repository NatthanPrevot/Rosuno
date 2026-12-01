"use client";

// The attorney selection form (MVP-001 S5). It posts the client's choice of
// one of their own open Intakes and of how soon they need help, with the
// directory selection the page was opened for, to the selection action, and
// shows only the fixed message for the state that action returns. The server
// decides everything again. MVP-001 S6: once the selection is recorded, the
// form offers the request review for exactly the Referral the database
// created.
//
// DEV-001 (journey fixes; C-REQ-2): when the directory card already chose
// Talk now or Schedule (DEV-001 pass 6: the selection's own request path,
// never its availability filter, which stays the filter the client saw), the
// path is posted as that choice and not asked again; with one open legal matter it is chosen
// already; once the database records the selection the client goes straight
// to Review for exactly the Referral it created (the link stays for a page
// without script). DEV-001 pass 10: with the profile booking panel's choice,
// and each legal matter titled by its practice area (C-INT-2).
//
// DEV-001 release 6 (pass 17b): the Review's "Your legal matter" (the
// selection page draws no form any more): the same form and action, the
// choice carried exactly (option, start and the price shown).

import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";

import { requestReviewPathFor } from "../../../../src/application/consultation-request.ts";
import {
  bookingChoiceQuery,
  INITIAL_SELECTION_STATE,
  type BookingChoice,
  type Selection,
  type SelectableIntake,
} from "../../../../src/application/discovery.ts";
import {
  Alert,
  ButtonLink,
  Choice,
  Cluster,
  FieldGroup,
  Stack,
  SubmitButton,
} from "../../../../src/presentation/design-system.tsx";
import {
  PATH_LABELS,
  REQUEST_REVIEW_LINK,
  selectionMessage,
} from "../../../../src/presentation/discovery-labels.ts";
import { INTAKE_STATE_LABELS } from "../../../../src/presentation/client-intake-labels.ts";
import { selectAttorneyAction } from "./actions.ts";
import { LocalTime } from "../../../../src/presentation/local-time.tsx";

// DEV-001 pass 10 (PASS3 C-PROF-1): the Review page for exactly the
// Referral the database created, with the profile booking panel's checked
// choice (an option the Review page checks again, a date its calendar opens
// on); the choice is never posted with the selection.
function reviewHrefFor(referralId: string, choice: BookingChoice): string {
  return [requestReviewPathFor(referralId), ...bookingChoiceQuery(choice)].join(
    "&",
  );
}

export function SelectionForm({
  selection,
  choice,
  intakes,
  submitLabel = "Continue to review",
}: {
  readonly selection: Selection;
  readonly choice: BookingChoice;
  readonly intakes: readonly SelectableIntake[];
  // DEV-001 release 6 (pass 17b): the Review's own words.
  readonly submitLabel?: string;
}) {
  const [state, action, pending] = useActionState(
    selectAttorneyAction,
    INITIAL_SELECTION_STATE,
  );
  const message = selectionMessage(state);
  const router = useRouter();
  useEffect(() => {
    if (state.status === "created") {
      router.push(reviewHrefFor(state.referralId, choice));
    }
  }, [state, router, choice]);
  const chosenPath = selection.requestPath;
  return (
    <Stack>
      {message === null ? null : (
        <Alert
          tone={message.tone}
          title={message.title}
          role={message.tone === "error" ? "alert" : "status"}
        >
          {message.body}
        </Alert>
      )}
      {state.status === "created" ? (
        <Cluster>
          <ButtonLink
            variant="primary"
            href={reviewHrefFor(state.referralId, choice)}
          >
            {REQUEST_REVIEW_LINK}
          </ButtonLink>
        </Cluster>
      ) : (
        <form action={action}>
          <input type="hidden" name="attorney" value={selection.attorneyId} />
          <input
            type="hidden"
            name="jurisdiction"
            value={selection.jurisdictionId}
          />
          {selection.practiceAreaId === null ? null : (
            <input
              type="hidden"
              name="practice_area"
              value={selection.practiceAreaId}
            />
          )}
          <input
            type="hidden"
            name="availability"
            value={selection.availability}
          />
          <input type="hidden" name="page" value={String(selection.page)} />
          {/* DEV-001 pass 6: the refinements of the list the client saw. */}
          {selection.refinements.modality === null ? null : (
            <input
              type="hidden"
              name="modality"
              value={selection.refinements.modality}
            />
          )}
          {selection.refinements.durationMinutes === null ? null : (
            <input
              type="hidden"
              name="duration"
              value={String(selection.refinements.durationMinutes)}
            />
          )}
          {selection.refinements.maxPriceMinor === null ? null : (
            <input
              type="hidden"
              name="max_price"
              value={String(selection.refinements.maxPriceMinor)}
            />
          )}
          <Stack>
            <FieldGroup legend="Which legal matter is this for?">
              {intakes.map((intake) => (
                <Choice
                  key={intake.id}
                  type="radio"
                  name="intake"
                  value={intake.id}
                  required
                  defaultChecked={intakes.length === 1}
                  label={
                    intake.practiceArea ?? (
                      <>
                        {"Legal matter started "}
                        <LocalTime at={intake.createdAt} style="day-time" />
                      </>
                    )
                  }
                  hint={
                    intake.practiceArea === null ? (
                      INTAKE_STATE_LABELS[intake.state].label
                    ) : (
                      <>
                        {`${INTAKE_STATE_LABELS[intake.state].label} · Started `}
                        <LocalTime at={intake.createdAt} style="day-time" />
                      </>
                    )
                  }
                />
              ))}
            </FieldGroup>
            {chosenPath === null ? (
              <FieldGroup legend="How soon do you need help?">
                <Choice
                  type="radio"
                  name="path"
                  value="instant"
                  required
                  label={PATH_LABELS.instant}
                />
                <Choice
                  type="radio"
                  name="path"
                  value="scheduled"
                  required
                  label={PATH_LABELS.scheduled}
                />
              </FieldGroup>
            ) : (
              <input type="hidden" name="path" value={chosenPath} />
            )}
            <Cluster>
              <SubmitButton variant="primary" disabled={pending}>
                {submitLabel}
              </SubmitButton>
            </Cluster>
          </Stack>
        </form>
      )}
    </Stack>
  );
}
