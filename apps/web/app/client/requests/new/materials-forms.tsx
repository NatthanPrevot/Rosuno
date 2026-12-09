"use client";

// The client's booking documents (DEV-001; Request.dc.html "Documents",
// optional): added in the review of a Talk Now or scheduled booking, kept
// with the client's own legal matter, and shared with the attorney only
// after the attorney accepts the request. The browser only offers the file
// the client chose; the server recognizes the type from the bytes and
// decides everything else again.

import { useActionState } from "react";

import {
  INITIAL_ACCESS_STATE,
  INITIAL_DOCUMENT_STATE,
  type DocumentActionState,
  type IntakeDocument,
  type MaterialAccessState,
} from "../../../../src/application/request-materials.ts";
import {
  Alert,
  Cluster,
  Stack,
  SubmitButton,
  Text,
  TextField,
} from "../../../../src/presentation/design-system.tsx";
import {
  openIntakeDocumentAction,
  removeIntakeDocumentAction,
  uploadIntakeDocumentAction,
} from "./materials-actions.ts";

const UPLOAD_MESSAGES: Readonly<
  Record<
    Exclude<DocumentActionState["status"], "idle" | "saved" | "removed">,
    { readonly title: string; readonly body: string }
  >
> = Object.freeze({
  "too-large": {
    title: "That file is too large",
    body: "That file is larger than the size allowed for a document. Choose a smaller file.",
  },
  empty: {
    title: "No file chosen",
    body: "Choose a PDF, PNG or JPEG file to add.",
  },
  "unsupported-format": {
    title: "That file type isn’t supported",
    body: "Add a PDF, PNG or JPEG file.",
  },
  "not-editable": {
    title: "Documents can’t be added now",
    body: "This legal matter has already been sent, so its documents can no longer change.",
  },
  limit: {
    title: "Document limit reached",
    body: "You have added as many documents as can be kept with one legal matter.",
  },
  "not-found": {
    title: "Legal matter not found",
    body: "Choose your legal matter, then add documents.",
  },
  "outcome-unknown": {
    title: "We couldn’t confirm the upload",
    body: "Refresh this page to see whether the document was saved before trying again.",
  },
  "sign-in-required": {
    title: "Sign in again",
    body: "Your session ended. Sign in to continue.",
  },
  denied: {
    title: "Not allowed",
    body: "This account can’t add documents.",
  },
  unavailable: {
    title: "Documents are unavailable right now",
    body: "Try again in a moment.",
  },
});

function sizeText(bytes: number): string {
  return bytes >= 1000 ? `${Math.round(bytes / 1000)} KB` : `${bytes} bytes`;
}

// A document the client chooses to take back before the matter is sent. It
// is no longer shown, counted or shared; the platform keeps the stored copy
// under its record-retention rules.
function RemoveDocument({
  intakeId,
  document,
}: {
  readonly intakeId: string;
  readonly document: IntakeDocument;
}) {
  const [state, action, pending] = useActionState<
    DocumentActionState,
    FormData
  >(removeIntakeDocumentAction, INITIAL_DOCUMENT_STATE);
  const failed =
    state.status === "idle" || state.status === "removed" ? null : state;
  return (
    <form action={action}>
      <input type="hidden" name="intake" value={intakeId} />
      <input type="hidden" name="resource" value={document.resourceId} />
      <input type="hidden" name="confirm" value="yes" />
      <SubmitButton variant="tertiary" disabled={pending}>
        Remove
      </SubmitButton>
      {failed === null ? null : (
        <Alert
          tone="warning"
          title="Couldn’t remove this document"
          role="alert"
        >
          Refresh the page and try again.
        </Alert>
      )}
    </form>
  );
}

const TYPE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "application/pdf": "PDF",
  "image/png": "PNG image",
  "image/jpeg": "JPEG image",
});

function OpenDocument({
  intakeId,
  document,
}: {
  readonly intakeId: string;
  readonly document: IntakeDocument;
}) {
  const [state, action, pending] = useActionState<
    MaterialAccessState,
    FormData
  >(openIntakeDocumentAction, INITIAL_ACCESS_STATE);
  return (
    <form action={action}>
      <input type="hidden" name="intake" value={intakeId} />
      <input type="hidden" name="resource" value={document.resourceId} />
      <Cluster>
        <Text tone="muted">{`${TYPE_LABELS[document.mimeType] ?? "Document"} · ${sizeText(document.byteSize)}`}</Text>
        {state.status === "ready" ? (
          <a className="link sm" href={state.url}>
            Download
          </a>
        ) : (
          <SubmitButton variant="tertiary" disabled={pending}>
            Open
          </SubmitButton>
        )}
      </Cluster>
      {state.status === "idle" || state.status === "ready" ? null : (
        <Alert
          tone="warning"
          title="Can’t open this document now"
          role="status"
        >
          Try again in a moment.
        </Alert>
      )}
    </form>
  );
}

export function RequestDocuments({
  intakeId,
  documents,
  open,
  maximum,
  maxBytes,
  editable,
}: {
  readonly intakeId: string;
  readonly documents: readonly IntakeDocument[];
  readonly open: boolean;
  readonly maximum: number;
  readonly maxBytes: number;
  readonly editable: boolean;
}) {
  const [state, action, pending] = useActionState(
    uploadIntakeDocumentAction,
    INITIAL_DOCUMENT_STATE,
  );
  const message =
    state.status === "idle" ||
    state.status === "saved" ||
    state.status === "removed"
      ? null
      : UPLOAD_MESSAGES[state.status];
  return (
    <Stack gap="tight">
      {message === null ? null : (
        <Alert tone="warning" title={message.title} role="alert">
          {message.body}
        </Alert>
      )}
      {state.status === "saved" ? (
        <Alert tone="success" title="Document added" role="status">
          It is kept with your legal matter.
        </Alert>
      ) : null}
      {documents.length === 0 ? null : (
        <Stack gap="tight">
          {documents.map((document) => (
            <Cluster key={document.resourceId}>
              <OpenDocument intakeId={intakeId} document={document} />
              {editable ? (
                <RemoveDocument intakeId={intakeId} document={document} />
              ) : null}
            </Cluster>
          ))}
        </Stack>
      )}
      {open ? (
        <form action={action}>
          <input type="hidden" name="intake" value={intakeId} />
          <Stack gap="tight">
            <TextField
              id="request-document-file"
              name="document"
              type="file"
              accept="application/pdf,image/png,image/jpeg"
              label="Add a document"
              hint={`PDF, PNG or JPEG, up to ${sizeText(maxBytes)} each, up to ${maximum} in all. You can remove a document before you send your request.`}
              required
            />
            <Cluster>
              <SubmitButton variant="secondary" disabled={pending}>
                Add document
              </SubmitButton>
            </Cluster>
          </Stack>
        </form>
      ) : (
        <Text tone="muted">
          {documents.length >= maximum
            ? "You have added the most documents that can be kept with one legal matter."
            : "Documents can’t be added to this legal matter now."}
        </Text>
      )}
    </Stack>
  );
}
