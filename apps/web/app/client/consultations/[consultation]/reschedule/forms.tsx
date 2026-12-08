"use client";

// The client's time change review (DEV-001 release 6 staging fixes, P3;
// P3 spec section 4.3; REQ:281, MAIN:4296).
//
// "Send request" posts the Consultation and the chosen start (a UTC minute)
// to the request action; the database decides everything again (the
// client's own Consultation, every refusal in order, the response deadline,
// the hold on the new time). A requested change opens the Consultation page;
// a time no longer available opens the picker again with the notice; any
// other answer shows its fixed message here. A hidden field only names the
// Consultation and the start; nothing else is sent.

import { useActionState } from "react";

import {
  INITIAL_TIME_CHANGE_STATE,
  type TimeChangeActionState,
} from "../../../../../src/application/time-changes.ts";
import {
  ActionDestination,
  AppLink,
} from "../../../../../src/presentation/app-link.tsx";
import {
  Alert,
  Cluster,
  Stack,
  SubmitButton,
} from "../../../../../src/presentation/design-system.tsx";
import {
  requestMessage,
  SEND_REQUEST,
  VIEW_CONSULTATION,
} from "../../../../../src/presentation/time-change-labels.ts";
import { requestTimeChangeAction } from "../../actions.ts";

export function RequestTimeChangeForm({
  consultationId,
  slot,
}: {
  readonly consultationId: string;
  // The chosen start as the panel's UTC minute key ("YYYYMMDDHHMM").
  readonly slot: string;
}) {
  const [state, action, pending] = useActionState<
    TimeChangeActionState,
    FormData
  >(requestTimeChangeAction, INITIAL_TIME_CHANGE_STATE);
  const message = requestMessage(state);
  const destination = state.status === "outcome" ? state.destination : null;
  return (
    <form action={action}>
      <Stack gap="tight">
        {message === null ? null : (
          <Alert
            tone={message.tone}
            title={message.title}
            role={message.tone === "error" ? "alert" : "status"}
          >
            {message.body}
          </Alert>
        )}
        <input type="hidden" name="consultation" value={consultationId} />
        <input type="hidden" name="slot" value={slot} />
        <Cluster>
          <SubmitButton
            variant="primary"
            disabled={pending || destination !== null}
          >
            {SEND_REQUEST}
          </SubmitButton>
          <AppLink
            className="btn btn-line"
            href={`/client/consultations/${consultationId}`}
          >
            {VIEW_CONSULTATION}
          </AppLink>
        </Cluster>
        <ActionDestination to={destination} />
      </Stack>
    </form>
  );
}
