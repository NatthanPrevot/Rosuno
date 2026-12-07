"use client";

// The staff outcome command (MVP-001 S11).
//
// The form names the Consultation (a hidden field), one of the outcome codes
// the page offers for its state, and optionally the explicit acknowledgement
// that the outcome contradicts the attendance evidence. The server re-checks
// the caller's step-up, identity and capability, and the database decides
// again: the capability for the Consultation's jurisdiction, the window rule,
// the evidence and every consequence. Nothing is decided automatically. The
// form shows only the fixed message for the state its action returns.

import { useActionState } from "react";

import {
  INITIAL_RECORD_STATE,
  type RecordActionState,
  type StaffOutcomeCode,
} from "../../../src/application/consultation-outcomes.ts";
import {
  INITIAL_END_NOTE_STATE,
  type EndNoteState,
} from "../../../src/application/consultation-timing.ts";
import {
  SHOW_DESCRIPTION_LABEL,
  SHOW_DESCRIPTION_NOTE,
} from "../../../src/presentation/consultation-timing-labels.ts";
import {
  messageOf,
  RECORD_MESSAGES,
  STAFF_OUTCOME_LABELS,
} from "../../../src/presentation/completion-labels.ts";
import {
  Alert,
  Choice,
  Cluster,
  FieldGroup,
  Stack,
  SubmitButton,
} from "../../../src/presentation/design-system.tsx";
import { recordOutcomeAction, revealEndNoteAction } from "./actions.ts";

export function RecordOutcomeForm({
  consultation,
  codes,
}: {
  readonly consultation: string;
  readonly codes: readonly StaffOutcomeCode[];
}) {
  const [state, action, pending] = useActionState<RecordActionState, FormData>(
    recordOutcomeAction,
    INITIAL_RECORD_STATE,
  );
  const message = messageOf(state, RECORD_MESSAGES);
  // The panel stays mounted after the outcome is recorded (no codes are then
  // offered), so the fixed outcome message stays in view.
  return (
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
      {codes.length === 0 ? null : (
        <form action={action}>
          <Stack gap="tight">
            <input type="hidden" name="consultation" value={consultation} />
            <FieldGroup id="outcome-codes" legend="Outcome">
              {codes.map((code) => (
                <Choice
                  key={code}
                  type="radio"
                  name="outcome"
                  value={code}
                  label={STAFF_OUTCOME_LABELS[code]}
                  required
                />
              ))}
            </FieldGroup>
            <Choice
              type="checkbox"
              name="acknowledge"
              value="yes"
              label="I have checked the attendance evidence and record this outcome even where the evidence disagrees"
            />
            <Cluster>
              <SubmitButton variant="primary" disabled={pending}>
                Record the outcome
              </SubmitButton>
            </Cluster>
          </Stack>
        </form>
      )}
    </Stack>
  );
}

// DEV-001 release 6 staging fixes (P2): "Show description" for the
// attorney's "Other" reason; the database records the view before answering.
export function ShowEndNote({
  consultation,
}: {
  readonly consultation: string;
}) {
  const [state, action, pending] = useActionState<EndNoteState, FormData>(
    revealEndNoteAction,
    INITIAL_END_NOTE_STATE,
  );
  if (state.status === "note") {
    return <p className="st-note">{state.note}</p>;
  }
  return (
    <form action={action}>
      <Stack gap="tight">
        {state.status === "none" ? (
          <p className="st-note">No description is recorded.</p>
        ) : null}
        {state.status === "unavailable" ? (
          <Alert tone="error" title="Not available" role="alert">
            The description could not be shown right now.
          </Alert>
        ) : null}
        {state.status === "step-up-required" ? (
          <Alert tone="warning" title="Confirm your sign-in" role="alert">
            Reload this page to confirm your sign-in, then try again.
          </Alert>
        ) : null}
        <input type="hidden" name="consultation" value={consultation} />
        <p className="st-note">{SHOW_DESCRIPTION_NOTE}</p>
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            {SHOW_DESCRIPTION_LABEL}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}
