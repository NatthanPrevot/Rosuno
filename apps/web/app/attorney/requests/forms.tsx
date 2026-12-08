"use client";

// The attorney's decision on a client's time change (DEV-001 release 6
// staging fixes, P3; P3 spec section 4.5; ATT:281, 1344-1351, 2187;
// MAIN:4301-4303).
//
// Accept posts the change and "accept" to the decision action; Decline asks
// first ("Decline this request? They're told, and the held time is
// released.") and posts "decline" from the second step. The action passes
// the step-up gate and the database decides everything (the attorney's own
// change, aal2, the deadline, a full re-check of the new time on accept: a
// failed re-check leaves the change open until its deadline). Only the fixed
// message of the answer is shown, with the deadline in the viewer's zone
// where the message names it. Hidden fields only name the change (and its
// Consultation, for the pages' refresh).

import { useActionState, useState } from "react";

import {
  INITIAL_TIME_CHANGE_STATE,
  type TimeChangeActionState,
} from "../../../src/application/time-changes.ts";
import {
  Alert,
  Button,
  Cluster,
  Stack,
  SubmitButton,
} from "../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import {
  ACCEPT_LABEL,
  DECLINE_CONFIRM,
  DECLINE_LABEL,
  DECLINE_REQUEST_LABEL,
  decideMessage,
  EXPIRED_LEAD,
  EXPIRED_TAIL,
  KEEP_LABEL,
  NOT_AVAILABLE_LEAD,
  NOT_AVAILABLE_TAIL,
} from "../../../src/presentation/time-change-labels.ts";
import { decideTimeChangeAction } from "./actions.ts";

export function TimeChangeDecision({
  timeChangeId,
  consultationId,
  respondBy,
  confirmText = DECLINE_CONFIRM,
}: {
  readonly timeChangeId: string;
  readonly consultationId: string;
  // The change's response deadline (an ISO instant).
  readonly respondBy: string;
  // The decline confirmation (the calendar's own wording there).
  readonly confirmText?: string;
}) {
  const [state, action, pending] = useActionState<
    TimeChangeActionState,
    FormData
  >(decideTimeChangeAction, INITIAL_TIME_CHANGE_STATE);
  // The answer the decline confirmation was asked after; a new answer ends it.
  const [confirmingAt, setConfirmingAt] =
    useState<TimeChangeActionState | null>(null);
  const message = decideMessage(state);
  const body =
    state.status === "outcome" && state.outcome === "not_available" ? (
      <>
        {`${NOT_AVAILABLE_LEAD} `}
        <LocalTime at={respondBy} style="day-time" />
        {` ${NOT_AVAILABLE_TAIL}`}
      </>
    ) : state.status === "outcome" && state.outcome === "expired" ? (
      <>
        {`${EXPIRED_LEAD} `}
        <LocalTime at={state.at ?? respondBy} style="day-time" />
        {` ${EXPIRED_TAIL}`}
      </>
    ) : (
      message?.body
    );
  const decided =
    state.status === "outcome" &&
    (state.outcome === "accepted" ||
      state.outcome === "declined" ||
      state.outcome === "expired" ||
      state.outcome === "already_decided");
  const hidden = (
    <>
      <input type="hidden" name="time_change" value={timeChangeId} />
      <input type="hidden" name="consultation" value={consultationId} />
    </>
  );
  return (
    <Stack gap="tight">
      {message === null ? null : (
        <Alert
          tone={message.tone}
          title={message.title}
          role={message.tone === "error" ? "alert" : "status"}
        >
          {body}
        </Alert>
      )}
      {decided ? null : confirmingAt === state ? (
        <form action={action}>
          <Stack gap="tight">
            <p className="sm b">{confirmText}</p>
            {hidden}
            <input type="hidden" name="decision" value="decline" />
            <Cluster>
              <Button
                variant="primary"
                disabled={pending}
                autoFocus
                onClick={() => setConfirmingAt(null)}
              >
                {KEEP_LABEL}
              </Button>
              <SubmitButton variant="secondary" disabled={pending}>
                {DECLINE_REQUEST_LABEL}
              </SubmitButton>
            </Cluster>
          </Stack>
        </form>
      ) : (
        <Cluster>
          <form action={action}>
            {hidden}
            <input type="hidden" name="decision" value="accept" />
            <SubmitButton variant="primary" disabled={pending}>
              {ACCEPT_LABEL}
            </SubmitButton>
          </form>
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() => setConfirmingAt(state)}
          >
            {DECLINE_LABEL}
          </Button>
        </Cluster>
      )}
    </Stack>
  );
}
