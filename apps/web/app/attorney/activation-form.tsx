"use client";

// Go live and Pause (DEV-001 release 6, pass 18a; owner decision register
// row 38): the one marketplace activation action, offered only where the
// database's own readiness read says every requirement is met (Go live) or
// the attorney is live (Pause, confirmed first). The database decides again.

import { useActionState, useState } from "react";

import {
  INITIAL_ACTIVATION_STATE,
  type ActivationActionState,
} from "../../src/application/marketplace-activation.ts";
import { ConfirmDialog } from "../../src/presentation/confirm-dialog.tsx";
import { Alert, SubmitButton } from "../../src/presentation/design-system.tsx";
import { changeListing } from "./activation-actions.ts";

function Outcome({ state }: { readonly state: ActivationActionState }) {
  switch (state.status) {
    case "live":
      return (
        <Alert tone="success" title="You're live" role="status">
          Clients can now find you wherever you&apos;re listed.
        </Alert>
      );
    case "paused":
      return (
        <Alert tone="success" title="Listing paused" role="status">
          Clients no longer see you. Go live again whenever you&apos;re ready.
        </Alert>
      );
    case "unchanged":
      return (
        <Alert tone="information" title="Nothing changed" role="status">
          Your listing was already in this state.
        </Alert>
      );
    case "not-ready":
      return (
        <Alert tone="warning" title="Not ready yet" role="alert">
          Something still needs doing before you can go live. Reload the page to
          see what&apos;s left.
        </Alert>
      );
    case "step-up-required":
      return (
        <Alert tone="warning" title="Confirm your sign-in" role="alert">
          Nothing was changed. Going live needs a sign-in confirmed with a code
          from your authenticator app. Reload this page to confirm it, then try
          again.
        </Alert>
      );
    case "denied":
      return (
        <Alert tone="warning" title="Not available" role="alert">
          This isn&apos;t available for this account.
        </Alert>
      );
    case "unavailable":
      return (
        <Alert tone="error" title="Unavailable" role="alert">
          This couldn&apos;t be completed right now. Reload the page to see your
          current listing, then try again.
        </Alert>
      );
    default:
      return null;
  }
}

export function GoLiveForm({ again = false }: { readonly again?: boolean }) {
  const [state, action, pending] = useActionState(
    changeListing,
    INITIAL_ACTIVATION_STATE,
  );
  return (
    <form action={action} className="rz-act__go">
      <input type="hidden" name="intent" value="go_live" />
      <SubmitButton variant="primary" disabled={pending}>
        {again ? "Go live again" : "Go live"}
      </SubmitButton>
      <Outcome state={state} />
    </form>
  );
}

export function PauseListingForm() {
  const [state, action, pending] = useActionState(
    changeListing,
    INITIAL_ACTIVATION_STATE,
  );
  const [open, setOpen] = useState(false);
  return (
    <form action={action} className="rz-act__go">
      <input type="hidden" name="intent" value="pause" />
      <button
        type="button"
        className="btn btn-line btn-sm"
        disabled={pending}
        onClick={() => setOpen(true)}
      >
        Pause listing
      </button>
      {open && state.status !== "paused" ? (
        <ConfirmDialog
          id="pause-listing-title"
          title="Pause your listing?"
          keepLabel="Stay live"
          confirmLabel="Pause listing"
          onKeep={() => setOpen(false)}
          pending={pending}
        >
          <p>
            Clients won&apos;t find you in the directory or be able to book you
            until you go live again. Consultations already booked aren&apos;t
            changed.
          </p>
        </ConfirmDialog>
      ) : null}
      <Outcome state={state} />
    </form>
  );
}
