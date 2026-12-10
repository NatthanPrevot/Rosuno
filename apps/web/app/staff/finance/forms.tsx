"use client";

// Finance workspace forms (MVP-001 S7).
//
// Each form names only the payment or exception it concerns and posts the
// staff member's own entries. The server re-checks the caller's step-up,
// identity and capability before anything is sent, and the database decides
// again and audits every change. Each form shows only the fixed message for
// the state its action returns.

import { useActionState } from "react";

import {
  INITIAL_FINANCE_STATE,
  REFUND_COMPONENTS,
  type FinanceActionState,
  type RefundComponent,
} from "../../../src/application/finance-workspace.ts";
import {
  Alert,
  Cluster,
  Stack,
  SubmitButton,
  TextAreaField,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import {
  ENTRY_TYPE_LABELS,
  financeMessage,
} from "../../../src/presentation/payment-labels.ts";
import { announcing } from "../../../src/presentation/recorded-notice.tsx";
import {
  assignExceptionAction,
  requestReconciliationAction,
  requestRefundAction,
  requestReleaseAction,
  resolveExceptionAction,
} from "./actions.ts";

// DEV-001 release 6 staging fixes (F19): a recorded refund request is also
// announced to the payment page's "Recorded" notice.
const announcedRefund = announcing(
  requestRefundAction,
  (state: FinanceActionState) => state.status === "recorded",
);

// DEV-001 release 6 staging fixes (final retest): a resolved exception
// leaves the open list with its form, so the resolution is also announced to
// the list's "Recorded" notice (as the review items' resolution is).
const announcedResolve = announcing(
  resolveExceptionAction,
  (state: FinanceActionState) => state.status === "recorded",
);

function Outcome({ state }: { readonly state: FinanceActionState }) {
  const message = financeMessage(state);
  if (message === null) {
    return null;
  }
  return (
    <Alert
      tone={message.tone}
      title={message.title}
      role={message.tone === "success" ? "status" : "alert"}
    >
      {message.body}
    </Alert>
  );
}

export function ReconcileForm({
  payment,
  label,
}: {
  readonly payment: string | null;
  readonly label: string;
}) {
  const [state, action, pending] = useActionState(
    requestReconciliationAction,
    INITIAL_FINANCE_STATE,
  );
  return (
    <form action={action}>
      <Stack gap="tight">
        <Outcome state={state} />
        {payment === null ? null : (
          <input type="hidden" name="payment" value={payment} />
        )}
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            {label}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function RefundForm({
  payment,
  remaining,
  full,
}: {
  readonly payment: string;
  // What remains of each component, already formatted in its currency.
  readonly remaining: Readonly<Record<RefundComponent, string>>;
  // The same amounts as plain decimals, for "Refund everything that remains".
  readonly full: Readonly<Record<RefundComponent, string>>;
}) {
  const [state, action, pending] = useActionState(
    announcedRefund,
    INITIAL_FINANCE_STATE,
  );
  return (
    <form action={action}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="payment" value={payment} />
        <Cluster>
          <button
            type="button"
            className="btn tertiary"
            onClick={(event) => {
              const form = event.currentTarget.form;
              if (form === null) {
                return;
              }
              for (const component of REFUND_COMPONENTS) {
                const field = form.elements.namedItem(component);
                if (field instanceof HTMLInputElement) {
                  field.value = full[component];
                }
              }
            }}
          >
            Refund everything that remains
          </button>
        </Cluster>
        {REFUND_COMPONENTS.map((component) => (
          <TextField
            key={component}
            id={`refund-${component}`}
            name={component}
            label={ENTRY_TYPE_LABELS[component]}
            hint={`At most ${remaining[component]}. Enter 0 to refund none of it.`}
            inputMode="decimal"
            autoComplete="off"
            required
          />
        ))}
        <TextAreaField
          id="refund-reason"
          name="reason"
          label="Reason"
          hint="Required, at most 500 characters."
          maxLength={500}
          required
        />
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            Request refund
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

// DEV-001 (journey fixes, S-FIN-1): asks for the release of the payment's
// uncaptured authorization, with a required reason; the database decides
// whether it is releasable now (a terminal outcome with nothing open).
export function ReleaseForm({ payment }: { readonly payment: string }) {
  const [state, action, pending] = useActionState(
    requestReleaseAction,
    INITIAL_FINANCE_STATE,
  );
  return (
    <form action={action}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="payment" value={payment} />
        <TextAreaField
          id="release-reason"
          name="reason"
          label="Reason"
          hint="Required, at most 500 characters."
          maxLength={500}
          required
        />
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            Release the authorization
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function AssignExceptionForm({
  exception,
  assign,
}: {
  readonly exception: string;
  readonly assign: "me" | "nobody";
}) {
  const [state, action, pending] = useActionState(
    assignExceptionAction,
    INITIAL_FINANCE_STATE,
  );
  return (
    <form action={action}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="exception" value={exception} />
        <input type="hidden" name="assign" value={assign} />
        <Cluster>
          <SubmitButton variant="tertiary" disabled={pending}>
            {assign === "me" ? "Assign to me" : "Clear assignment"}
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}

export function ResolveExceptionForm({
  exception,
}: {
  readonly exception: string;
}) {
  const [state, action, pending] = useActionState(
    announcedResolve,
    INITIAL_FINANCE_STATE,
  );
  return (
    <form action={action}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="exception" value={exception} />
        <TextAreaField
          id={`resolve-${exception}`}
          name="notes"
          label="Resolution notes"
          hint="Required, at most 2,000 characters."
          maxLength={2000}
          required
        />
        <Cluster>
          <SubmitButton variant="secondary" disabled={pending}>
            Resolve
          </SubmitButton>
        </Cluster>
      </Stack>
    </form>
  );
}
