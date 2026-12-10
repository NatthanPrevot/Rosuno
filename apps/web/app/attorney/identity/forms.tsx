"use client";

// The application's identity step (DEV-001): choose the document type, add
// each side with a summary of the chosen file, and send it. Files go to
// private storage (the page allows images from its own origin only, so no
// local image preview is made).
// Values come from the server-rendered entry; the actions decide everything.

import { useActionState, useState } from "react";

import type {
  IdentityActionState,
  IdentityEntry,
  IdentitySide,
} from "../../../src/application/attorney-identity.ts";
import { INITIAL_IDENTITY_STATE } from "../../../src/application/attorney-identity.ts";
import {
  Alert,
  Cluster,
  SelectField,
  Stack,
  Status,
  SubmitButton,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import {
  documentSizeText,
  documentTypeLabel,
} from "../../../src/presentation/document-tile.tsx";
import {
  openIdentity,
  resubmitIdentity,
  saveIdentity,
  uploadIdentity,
} from "./actions.ts";

type Action = (
  previous: IdentityActionState,
  formData: FormData,
) => Promise<IdentityActionState>;

function useForm(action: Action) {
  return useActionState(action, INITIAL_IDENTITY_STATE);
}

const MESSAGES = {
  saved: ["Saved", "Your choice is saved."],
  uploaded: ["File added", "Only you and the reviewing staff can open it."],
  sent: ["Sent for review", "Staff will look at it next."],
  locked: ["Can't change this now", "It's with staff or already accepted."],
  failed: ["The file didn't upload", "Try again."],
} as const;

function Result({ state }: { readonly state: IdentityActionState }) {
  if (state.status === "outcome") {
    return (
      <Alert
        tone={
          state.result === "locked" || state.result === "failed"
            ? "error"
            : "success"
        }
        title={MESSAGES[state.result][0]}
        role={
          state.result === "locked" || state.result === "failed"
            ? "alert"
            : "status"
        }
      >
        {MESSAGES[state.result][1]}
      </Alert>
    );
  }
  if (state.status === "invalid" && state.errors.form !== undefined) {
    return (
      <Alert tone="error" title="Check the form" role="alert">
        {state.errors.form[0]}
      </Alert>
    );
  }
  if (state.status === "denied" || state.status === "unavailable") {
    return (
      <Alert tone="error" title="That didn't go through" role="alert">
        Reload the page and try again.
      </Alert>
    );
  }
  return null;
}

function errorsOf(state: IdentityActionState, field: string) {
  return state.status === "invalid" ? state.errors[field] : undefined;
}

function TypeForm({ entry }: { readonly entry: IdentityEntry }) {
  const [state, formAction, pending] = useForm(saveIdentity);
  const locked =
    entry.item?.state === "submitted" || entry.item?.state === "accepted";
  return (
    <form action={formAction}>
      <Stack>
        <Result state={state} />
        <input type="hidden" name="jurisdiction" value={entry.jurisdictionId} />
        <SelectField
          id={`identity-type-${entry.jurisdictionId}`}
          name="id_type"
          label="Document type"
          defaultValue={entry.item?.idType ?? ""}
          disabled={locked}
          required
          errors={errorsOf(state, "id_type")}
        >
          <option value="">Choose one</option>
          {entry.idTypes.map((type) => (
            <option key={type.code} value={type.code}>
              {type.label}
            </option>
          ))}
        </SelectField>
        {entry.dateOfBirthRequired ? (
          <TextField
            id={`identity-dob-${entry.jurisdictionId}`}
            name="date_of_birth"
            type="date"
            label="Date of birth"
            hint="Only staff reviewing your identity see this."
            defaultValue={entry.item?.dateOfBirth ?? ""}
            disabled={locked}
            required
            errors={errorsOf(state, "date_of_birth")}
          />
        ) : null}
        {locked ? null : (
          <Cluster>
            <SubmitButton variant="secondary" disabled={pending}>
              {entry.item === null ? "Continue" : "Save"}
            </SubmitButton>
          </Cluster>
        )}
      </Stack>
    </form>
  );
}

function OpenFile({ resource }: { readonly resource: string }) {
  const [state, formAction, pending] = useForm(openIdentity);
  return (
    <form action={formAction}>
      <input type="hidden" name="resource" value={resource} />
      {state.status === "download" ? (
        <a className="btn btn-quiet" data-variant="tertiary" href={state.url}>
          View file
        </a>
      ) : (
        <SubmitButton variant="tertiary" disabled={pending}>
          View file
        </SubmitButton>
      )}
    </form>
  );
}

function SideForm({
  entry,
  side,
  label,
  held,
}: {
  readonly entry: IdentityEntry;
  readonly side: IdentitySide;
  readonly label: string;
  readonly held: string | null;
}) {
  const [state, formAction, pending] = useForm(uploadIdentity);
  const [chosen, setChosen] = useState<string | null>(null);
  const item = entry.item;
  if (item === null) {
    return null;
  }
  const locked = item.state === "submitted" || item.state === "accepted";
  return (
    <form action={formAction} data-pending="a file you haven't uploaded">
      <Stack gap="tight">
        <Result state={state} />
        <input type="hidden" name="item" value={item.id} />
        <input type="hidden" name="side" value={side} />
        <div className="row between">
          <span className="sm l-fw600">{label}</span>
          {held === null ? (
            <Status tone="neutral">Not added</Status>
          ) : (
            <Status tone="success">Added</Status>
          )}
        </div>
        {held === null ? null : <OpenFile resource={held} />}
        {locked ? null : (
          <>
            <TextField
              id={`identity-file-${item.id}-${side}`}
              name="document"
              type="file"
              accept="application/pdf,image/png,image/jpeg"
              label={held === null ? "Choose a file" : "Replace the file"}
              hint="A PDF, PNG or JPEG file of at most 1 MB. Only you and the staff reviewing your application can open it."
              required
              errors={errorsOf(state, "document")}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                setChosen(
                  file === undefined
                    ? null
                    : [
                        file.name,
                        documentTypeLabel(file.type),
                        documentSizeText(file.size),
                      ]
                        .filter((part) => part !== null)
                        .join(" · "),
                );
              }}
            />
            {chosen === null ? null : (
              <p
                className="xs muted"
                role="status"
              >{`Ready to upload: ${chosen}`}</p>
            )}
            <Cluster>
              <SubmitButton variant="secondary" disabled={pending}>
                {held === null ? "Upload" : "Replace"}
              </SubmitButton>
            </Cluster>
          </>
        )}
      </Stack>
    </form>
  );
}

function SendForm({ item }: { readonly item: string }) {
  const [state, formAction, pending] = useForm(resubmitIdentity);
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Result state={state} />
        <input type="hidden" name="item" value={item} />
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            Send the correction
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

const STATE_PILL = {
  draft: { tone: "neutral", text: "Not sent yet" },
  submitted: { tone: "neutral", text: "With staff" },
  information_requested: { tone: "warning", text: "Needs a correction" },
  accepted: { tone: "success", text: "Accepted" },
} as const;

export function IdentityCard({ entry }: { readonly entry: IdentityEntry }) {
  const item = entry.item;
  const type = entry.idTypes.find((t) => t.code === item?.idType) ?? null;
  const front = item?.documents.find((d) => d.side === "front") ?? null;
  const back = item?.documents.find((d) => d.side === "back") ?? null;
  const pill = STATE_PILL[item?.state ?? "draft"];
  return (
    <li className="rz-cred" id={`identity-${entry.jurisdictionId}`}>
      <div className="row between rz-cred__head">
        <span className="rz-cred__t">
          <span className="xs subtle">Identity check</span>
          <span className="sm l-fw600">{entry.jurisdictionName}</span>
        </span>
        <Status tone={pill.tone}>{pill.text}</Status>
      </div>
      {item?.state === "information_requested" && item.staffNote ? (
        <Alert tone="warning" title="Staff asked for a correction">
          {item.staffNote}
        </Alert>
      ) : null}
      <Stack>
        <TypeForm entry={entry} />
        {item !== null && type !== null ? (
          <>
            <SideForm
              entry={entry}
              side="front"
              label={
                type.backRequired ? "Front of the document" : "The document"
              }
              held={front?.resourceId ?? null}
            />
            {type.backRequired ? (
              <SideForm
                entry={entry}
                side="back"
                label="Back of the document"
                held={back?.resourceId ?? null}
              />
            ) : null}
            {item.state === "information_requested" ? (
              <SendForm item={item.id} />
            ) : null}
          </>
        ) : null}
      </Stack>
    </li>
  );
}
