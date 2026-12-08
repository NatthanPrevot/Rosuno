"use client";

// The attorney's report form (MVP-001 S11).
//
// The form may name one of the attorney's own Consultations and carry an
// optional statement (PS-A6 section 5); the attorney is always the
// complainant and the server decides afresh. It shows only the fixed message
// for the state its action returns.

import { useActionState } from "react";

import {
  INITIAL_OPEN_STATE,
  MAX_STATEMENT,
  type OpenActionState,
} from "../../../src/application/complaints.ts";
import {
  COMPLAINT_STATEMENT_HINT,
  messageOf,
  OPEN_MESSAGES,
} from "../../../src/presentation/completion-labels.ts";
import {
  Alert,
  Cluster,
  SelectField,
  Stack,
  SubmitButton,
  TextAreaField,
} from "../../../src/presentation/design-system.tsx";
import { useLocalText } from "../../../src/presentation/local-time.tsx";
import { openComplaintAction } from "./actions.ts";

export function ReportForm({
  consultations,
  selected,
}: {
  // The client's own Consultations: id and a plain description.
  readonly consultations: readonly {
    readonly id: string;
    readonly label: string;
    // DEV-001 release 6 staging fixes (F6): its booked start, shown in the
    // viewer's own zone; null when none.
    readonly at?: string | null;
  }[];
  readonly selected: string | null;
}) {
  const [state, action, pending] = useActionState<OpenActionState, FormData>(
    openComplaintAction,
    INITIAL_OPEN_STATE,
  );
  const message = messageOf(state, OPEN_MESSAGES);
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
        <SelectField
          id="report-consultation"
          name="consultation"
          label="Which consultation is it about?"
          hint="Choose none if it is not about one consultation."
          defaultValue={selected ?? ""}
        >
          <option value="">None</option>
          {consultations.map((entry) => (
            <ConsultationOption key={entry.id} entry={entry} />
          ))}
        </SelectField>
        <TextAreaField
          id="report-statement"
          name="statement"
          label="What happened (optional)"
          hint={`${COMPLAINT_STATEMENT_HINT} At most ${MAX_STATEMENT.toLocaleString("en-US")} characters.`}
          maxLength={MAX_STATEMENT}
        />
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            Report the problem
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

// One Consultation's choice: its description and, when booked, its start in
// the viewer's own zone (DEV-001 release 6 staging fixes, F6).
function ConsultationOption({
  entry,
}: {
  readonly entry: {
    readonly id: string;
    readonly label: string;
    readonly at?: string | null;
  };
}) {
  const at = useLocalText(entry.at ?? "", "slot");
  return (
    <option value={entry.id}>
      {entry.at == null ? entry.label : `${entry.label}, ${at}`}
    </option>
  );
}
