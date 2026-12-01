"use client";

// Staff practice-area review forms (DEV-001 pass 5).
//
// Each form posts one action of the review to the server action and shows
// only the fixed message for the state it returns. Hidden fields only name
// the membership and request the page shows; the server reads both again
// and the database decides.
//
// DEV-001 release 4 (pass 15a): the record's actions row; each action but
// Start review confirms in the design's dialog with its fields.

import { useActionState, useEffect, useState } from "react";

import {
  INITIAL_STAFF_PRACTICE_AREA_STATE,
  type ReviewAction,
  type StaffPracticeAreaActionState,
} from "../../../../src/application/staff-practice-areas.ts";
import { ConfirmDialog } from "../../../../src/presentation/confirm-dialog.tsx";
import {
  Alert,
  Button,
  Choice,
  Cluster,
  FieldGroup,
  Stack,
  TextAreaField,
  TextField,
} from "../../../../src/presentation/design-system.tsx";
import { OUTCOME_MESSAGES } from "../../../../src/presentation/practice-area-labels.ts";
import {
  announcing,
  RecordedNotice,
} from "../../../../src/presentation/recorded-notice.tsx";
import { openDocumentAction, reviewAction } from "./actions.ts";

const announcedReview = announcing(
  reviewAction,
  (state: StaffPracticeAreaActionState) =>
    state.status === "outcome" && state.outcome === "applied",
);

export { RecordedNotice };

function errorsOf(state: StaffPracticeAreaActionState, field: string) {
  return state.status === "invalid" ? state.errors[field] : undefined;
}

function Outcome({ state }: { readonly state: StaffPracticeAreaActionState }) {
  switch (state.status) {
    case "outcome": {
      const message = OUTCOME_MESSAGES[state.outcome];
      return (
        <Alert
          tone={message.tone}
          title={state.outcome === "applied" ? "Recorded" : message.title}
          role={message.tone === "success" ? "status" : "alert"}
        >
          {state.outcome === "applied"
            ? "The decision is recorded and the attorney is told."
            : message.body}
        </Alert>
      );
    }
    case "invalid":
      return (
        <Alert tone="error" title="Check the form" role="alert">
          Some details need attention before this can be recorded.
        </Alert>
      );
    case "sign-in-required":
      return (
        <Alert tone="warning" title="Sign in again" role="alert">
          Your session has ended. Sign in again to continue.
        </Alert>
      );
    case "denied":
      return (
        <Alert tone="warning" title="Not available" role="alert">
          This action is not available to this account for this record.
        </Alert>
      );
    case "unavailable":
      return (
        <Alert tone="error" title="Unavailable" role="alert">
          This could not be completed right now. Please try again later.
        </Alert>
      );
    case "step-up-required":
      return (
        <Alert tone="warning" title="Confirm your sign-in" role="alert">
          Nothing was sent. Reload this page to confirm your sign-in with your
          authenticator app, then try again.
        </Alert>
      );
    // DEV-001 pass 6: a supporting document that cannot be opened.
    case "document":
      return (
        <Alert tone="warning" title="Not available" role="alert">
          {state.result === "held"
            ? "This document is under a hold and cannot be opened."
            : "This document cannot be opened right now."}
        </Alert>
      );
    default:
      return null;
  }
}

const LABELS: Readonly<Record<ReviewAction, string>> = {
  start_review: "Start review",
  request_information: "Request more information",
  approve: "Approve",
  deny: "Deny",
  suspend: "Suspend",
  reinstate: "Reinstate",
  revoke: "Revoke",
};

// DEV-001 release 4 (pass 15a; HOSTED-UX-AUDIT S10): what each action does,
// said in its confirmation.
const BODIES: Readonly<Record<ReviewAction, string>> = {
  start_review: "The attorney sees that review has started.",
  request_information:
    "The request goes back to the attorney with your message until they send it again.",
  approve:
    "The attorney can offer this practice area on Rosuno in this jurisdiction.",
  deny: "The request is not approved. The decision and your message are kept on the record.",
  suspend:
    "The attorney stops offering this practice area here until it is reinstated.",
  reinstate: "The attorney can offer this practice area here again.",
  revoke:
    "The approval ends for good. A new request would be needed to offer it again.",
};

// DEV-001 release 4 (pass 15a; HOSTED-UX-AUDIT S10): one action of the
// record's actions row. Start review posts at once; every other action
// opens the design's confirmation dialog holding its fields (the message to
// the attorney, the internal note, and for an approval its dates and the
// specializations needing review), whose confirming button submits the
// unchanged review action; the server and the database decide again.
export function ReviewForm({
  membership,
  request,
  action,
  subcategories = [],
}: {
  readonly membership: string;
  readonly request: string | null;
  readonly action: ReviewAction;
  readonly subcategories?: readonly {
    readonly id: string;
    readonly name: string;
  }[];
}) {
  // DEV-001 (hosted E2E D7): an applied decision is announced to the
  // page's "Recorded" notice, which stays after the refreshed page removes
  // the decided form.
  const [state, formAction, pending] = useActionState(
    announcedReview,
    INITIAL_STAFF_PRACTICE_AREA_STATE,
  );
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (state.status !== "idle" && state.status !== "invalid") {
      setOpen(false);
    }
  }, [state]);
  const message =
    action === "request_information" ||
    action === "deny" ||
    action === "suspend" ||
    action === "revoke" ||
    action === "reinstate" ||
    action === "approve";
  const note = action !== "start_review" && action !== "request_information";
  const destructive =
    action === "deny" || action === "suspend" || action === "revoke";
  const fields = (
    <Stack>
      <p>{BODIES[action]}</p>
      {action === "approve" ? (
        <>
          <TextField
            id={`pa-from-${action}`}
            name="effective_from"
            type="date"
            label="Approved from (optional)"
            hint="Empty means from now."
            errors={errorsOf(state, "effective_from")}
          />
          <TextField
            id={`pa-until-${action}`}
            name="effective_until"
            type="date"
            label="Approved until (optional)"
            errors={errorsOf(state, "effective_until")}
          />
          {subcategories.length === 0 ? null : (
            <FieldGroup
              id="pa-approve-subcategories"
              legend="Specializations needing review to approve"
            >
              {subcategories.map((sub) => (
                <Choice
                  key={sub.id}
                  type="checkbox"
                  name="approved_subcategory"
                  value={sub.id}
                  label={sub.name}
                />
              ))}
            </FieldGroup>
          )}
        </>
      ) : null}
      {message ? (
        <TextAreaField
          id={`pa-message-${action}`}
          name="message"
          label={
            action === "approve" || action === "reinstate"
              ? "Message to the attorney (optional)"
              : "Message to the attorney"
          }
          rows={3}
          maxLength={1000}
          errors={errorsOf(state, "message")}
        />
      ) : null}
      {note ? (
        <TextAreaField
          id={`pa-note-${action}`}
          name="note"
          label="Internal note (staff only)"
          rows={2}
          maxLength={500}
          errors={errorsOf(state, "note")}
        />
      ) : null}
    </Stack>
  );
  return (
    <form action={formAction} className="st-decform">
      <input type="hidden" name="membership" value={membership} />
      <input type="hidden" name="request" value={request ?? ""} />
      <input type="hidden" name="action" value={action} />
      {action === "start_review" ? (
        <button
          className="btn btn-line btn-sm"
          type="submit"
          disabled={pending}
        >
          {LABELS[action]}
        </button>
      ) : (
        <button
          className={
            action === "approve" ? "btn btn-ink btn-sm" : "btn btn-line btn-sm"
          }
          type="button"
          disabled={pending}
          onClick={() => setOpen(true)}
        >
          {LABELS[action]}
        </button>
      )}
      {open ? (
        <ConfirmDialog
          id={`pa-${action}-title`}
          title={`${LABELS[action]}?`}
          keepLabel="Keep reviewing"
          confirmLabel={LABELS[action]}
          onKeep={() => setOpen(false)}
          pending={pending}
          destructive={destructive}
        >
          {fields}
        </ConfirmDialog>
      ) : null}
      <Outcome state={state} />
    </form>
  );
}

// DEV-001 pass 6: opens one supporting document (the database authorizes it
// for this staff member first; the download address lasts a minute).
export function StaffDocumentOpenForm({
  resource,
}: {
  readonly resource: string;
}) {
  const [state, formAction, pending] = useActionState(
    openDocumentAction,
    INITIAL_STAFF_PRACTICE_AREA_STATE,
  );
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="resource" value={resource} />
        {state.status === "download" ? (
          <Cluster>
            <a
              className="btn btn-quiet"
              data-variant="tertiary"
              href={state.url}
            >
              Download now
            </a>
          </Cluster>
        ) : (
          <Cluster>
            <Button variant="tertiary" type="submit" disabled={pending}>
              Download
            </Button>
          </Cluster>
        )}
      </Stack>
    </form>
  );
}
