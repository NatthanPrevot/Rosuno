"use client";

// The forms of the client's Payment methods (DEV-001): adding a card (the
// client's explicit consent, then the payment provider's hosted page) and
// removing one. Presentation of the state each action answers with; the
// actions and the database decide everything.

import { useActionState } from "react";

import {
  Alert,
  FormSubmit,
} from "../../../../src/presentation/design-system.tsx";
import {
  addPaymentMethodAction,
  removePaymentMethodAction,
  type PaymentMethodFormState,
} from "./actions.ts";

const IDLE: PaymentMethodFormState = { status: "idle" };

const MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  "consent-required": "Please agree to keep the card before adding it.",
  limit: "You keep the most cards allowed. Remove one to add another.",
  invalid: "That card could not be found.",
  denied: "Only client accounts keep payment methods.",
  unavailable: "That didn’t work. Please try again.",
});

export function AddPaymentMethodForm() {
  const [state, action, pending] = useActionState(addPaymentMethodAction, IDLE);
  const message = MESSAGES[state.status];
  return (
    <form action={action} className="cx-pmadd">
      <label className="row l-g10-aicenter">
        <input type="checkbox" name="consent" value="yes" required />
        <span className="sm">
          I agree that Rosuno may keep this card with its payment provider so I
          can choose it later. I can remove it at any time. Nothing is charged
          by saving a card.
        </span>
      </label>
      {message === undefined ? null : (
        <Alert tone="warning" title="Payment methods" role="status">
          {message}
        </Alert>
      )}
      <FormSubmit className="btn btn-ink btn-sm l-mt12" disabled={pending}>
        Add a payment method
      </FormSubmit>
    </form>
  );
}

export function RemovePaymentMethodForm({
  methodId,
  label,
}: {
  readonly methodId: string;
  readonly label: string;
}) {
  const [state, action, pending] = useActionState(
    removePaymentMethodAction,
    IDLE,
  );
  const message = MESSAGES[state.status];
  return (
    <form action={action} className="cx-pmconf">
      <span>{`Remove ${label}?`}</span>
      <input type="hidden" name="method" value={methodId} />
      {message === undefined ? null : <span role="status">{message}</span>}
      <FormSubmit className="btn btn-ink btn-sm" disabled={pending}>
        Remove
      </FormSubmit>
    </form>
  );
}
