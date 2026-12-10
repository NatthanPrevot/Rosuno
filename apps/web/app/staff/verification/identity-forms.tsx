"use client";

// Staff identity-step forms (DEV-001): the jurisdiction's setting and the
// reviewer's decision on one submitted item. Values shown come from the
// server-rendered record; the actions decide everything.

import { useActionState } from "react";

import {
  INITIAL_STAFF_IDENTITY_STATE,
  type StaffIdentityState,
} from "../../../src/application/staff-identity.ts";
import {
  Alert,
  Choice,
  Cluster,
  Stack,
  SubmitButton,
  TextAreaField,
} from "../../../src/presentation/design-system.tsx";
import {
  decideIdentity,
  openIdentityFile,
  saveIdentitySetting,
} from "./identity-actions.ts";

type Action = (
  previous: StaffIdentityState,
  formData: FormData,
) => Promise<StaffIdentityState>;

function useForm(action: Action) {
  return useActionState(action, INITIAL_STAFF_IDENTITY_STATE);
}

const DONE = {
  saved: ["Saved", "The setting applies to new and open applications."],
  unchanged: ["Nothing changed", "That is already the setting."],
  decided: ["Recorded", "The applicant sees the result."],
  locked: [
    "Can't change this now",
    "The item is no longer waiting for review.",
  ],
} as const;

function Result({ state }: { readonly state: StaffIdentityState }) {
  if (state.status === "done") {
    return (
      <Alert
        tone={state.result === "locked" ? "warning" : "success"}
        title={DONE[state.result][0]}
        role="status"
      >
        {DONE[state.result][1]}
      </Alert>
    );
  }
  if (state.status === "denied" || state.status === "unavailable") {
    return (
      <Alert tone="error" title="That didn't go through" role="alert">
        You may not have permission here, or the service is busy. Reload and try
        again.
      </Alert>
    );
  }
  return null;
}

function errorsOf(state: StaffIdentityState, field: string) {
  return state.status === "invalid" ? state.errors[field] : undefined;
}

export function IdentitySettingForm({
  jurisdiction,
  required,
  dateOfBirthRequired,
  types,
}: {
  readonly jurisdiction: string;
  readonly required: boolean;
  readonly dateOfBirthRequired: boolean;
  readonly types: string;
}) {
  const [state, formAction, pending] = useForm(saveIdentitySetting);
  return (
    <form action={formAction}>
      <Stack>
        <Result state={state} />
        <input type="hidden" name="jurisdiction" value={jurisdiction} />
        <Choice
          type="checkbox"
          name="required"
          label="Ask applicants licensed here for an identity document"
          defaultChecked={required}
        />
        <TextAreaField
          id={`identity-types-${jurisdiction}`}
          name="types"
          label="Accepted document types"
          hint="One per line. Add (front and back) to ask for both sides, for example: Driving licence (front and back)."
          rows={4}
          defaultValue={types}
          errors={errorsOf(state, "types")}
        />
        <Choice
          type="checkbox"
          name="date_of_birth_required"
          label="Also ask for the date of birth"
          defaultChecked={dateOfBirthRequired}
        />
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            Save the identity check
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function IdentityFileButton({
  resource,
  label,
}: {
  readonly resource: string;
  readonly label: string;
}) {
  const [state, formAction, pending] = useForm(openIdentityFile);
  return (
    <form action={formAction}>
      <input type="hidden" name="resource" value={resource} />
      {state.status === "download" ? (
        <a
          className="btn btn-line btn-sm"
          href={state.url}
          target="_blank"
          rel="noreferrer"
        >
          {`Download ${label.toLowerCase()}`}
        </a>
      ) : (
        <SubmitButton variant="secondary" disabled={pending}>
          {`Open ${label.toLowerCase()}`}
        </SubmitButton>
      )}
      <Result state={state} />
    </form>
  );
}

export function IdentityReviewForm({ item }: { readonly item: string }) {
  const [state, formAction, pending] = useForm(decideIdentity);
  return (
    <form action={formAction}>
      <Stack>
        <Result state={state} />
        <input type="hidden" name="item" value={item} />
        <TextAreaField
          id={`identity-note-${item}`}
          name="note"
          label="What should the applicant correct? (needed to ask for a correction)"
          maxLength={500}
          rows={2}
          errors={errorsOf(state, "note")}
        />
        <div className="st-decbtns" role="group" aria-label="Identity decision">
          <SubmitButton
            variant="primary"
            name="decision"
            value="accepted"
            disabled={pending}
          >
            Accept the identity document
          </SubmitButton>
          <SubmitButton
            variant="secondary"
            name="decision"
            value="information_requested"
            disabled={pending}
          >
            Ask for a correction
          </SubmitButton>
        </div>
      </Stack>
    </form>
  );
}
