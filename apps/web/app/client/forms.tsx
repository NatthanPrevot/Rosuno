"use client";

// Client workspace start form (P5-001). It posts to the start action and
// shows only the fixed message for the state that action returns; on
// success the new Intake opens (DEV-001 release 6, pass 17a: the page the
// action answered with, through the App Router). DEV-001: the owner's UI/UX
// design names the action after the legal matter it starts ("Start a new
// matter", or, where the list is empty, the design's "Help me find an
// attorney"); the form and its action are unchanged.
//
// DEV-001 (journey fixes): a form opened for an attorney selection carries
// that selection's own checked values as hidden fields, so the new legal
// matter's page can lead back to the same selection once it is submitted;
// the server checks them again and rebuilds the return from them. DEV-001
// release 6 (pass 17b2): and the booking panel's exact choice (option, date,
// start and price shown), so the client comes back to the Review of exactly
// that choice.

import { useActionState } from "react";

import { INITIAL_CLIENT_INTAKE_STATE } from "../../src/application/client-intake.ts";
import {
  bookingChoiceQuery,
  INTAKE_CONTINUATION_NEXT,
  NO_BOOKING_CHOICE,
  type BookingChoice,
  type Selection,
} from "../../src/application/sign-in-continuation.ts";
import {
  ActionDestination,
  Alert,
  FormSubmit,
} from "../../src/presentation/design-system.tsx";
import { outcomeMessage } from "../../src/presentation/client-intake-labels.ts";
import { startIntakeAction, type StartIntakeActionState } from "./actions.ts";

export function StartIntakeForm({
  prominent = false,
  continuation = null,
  choice = NO_BOOKING_CHOICE,
}: {
  // The empty list's call to action (the design's ink button).
  readonly prominent?: boolean;
  // The attorney selection to return to once the matter is submitted.
  readonly continuation?: Selection | null;
  // DEV-001 release 6 (pass 17b2): the booking panel's exact choice, carried
  // with the selection (the server checks it again).
  readonly choice?: BookingChoice;
}) {
  const [state, action, pending] = useActionState<
    StartIntakeActionState,
    FormData
  >(startIntakeAction, INITIAL_CLIENT_INTAKE_STATE);
  const message = outcomeMessage(state);
  return (
    <form action={action}>
      {/* DEV-001 release 6 (pass 17a): the new legal matter's page, as the
          server answered it. */}
      <ActionDestination to={state.destination ?? null} />
      {continuation === null ? null : (
        <>
          <input type="hidden" name="next" value={INTAKE_CONTINUATION_NEXT} />
          <input
            type="hidden"
            name="attorney"
            value={continuation.attorneyId}
          />
          <input
            type="hidden"
            name="jurisdiction"
            value={continuation.jurisdictionId}
          />
          {continuation.practiceAreaId === null ? null : (
            <input
              type="hidden"
              name="practice_area"
              value={continuation.practiceAreaId}
            />
          )}
          <input
            type="hidden"
            name="availability"
            value={continuation.availability}
          />
          <input type="hidden" name="dpage" value={String(continuation.page)} />
          {continuation.requestPath === null ? null : (
            <input type="hidden" name="path" value={continuation.requestPath} />
          )}
          {continuation.refinements.modality === null ? null : (
            <input
              type="hidden"
              name="modality"
              value={continuation.refinements.modality}
            />
          )}
          {continuation.refinements.durationMinutes === null ? null : (
            <input
              type="hidden"
              name="duration"
              value={String(continuation.refinements.durationMinutes)}
            />
          )}
          {continuation.refinements.maxPriceMinor === null ? null : (
            <input
              type="hidden"
              name="max_price"
              value={String(continuation.refinements.maxPriceMinor)}
            />
          )}
          {bookingChoiceQuery(choice).map((pair) => {
            const [name, value] = pair.split("=");
            return <input key={name} type="hidden" name={name} value={value} />;
          })}
        </>
      )}
      {message === null ? null : (
        <Alert
          tone={message.tone}
          title={message.title}
          role={message.tone === "error" ? "alert" : "status"}
        >
          {message.body}
        </Alert>
      )}
      <FormSubmit
        className={prominent ? "btn btn-ink btn-sm" : "btn btn-line btn-sm"}
        disabled={pending}
      >
        {continuation !== null
          ? "Start a legal matter"
          : prominent
            ? "Help me find an attorney"
            : "Start a new matter"}
      </FormSubmit>
    </form>
  );
}
