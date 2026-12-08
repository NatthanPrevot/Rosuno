"use client";

// The request withdrawal form (MVP-001 S6). It posts exactly the Request id
// to the withdrawal action and shows only the fixed message for the state
// that action returns. The server decides everything again, including
// whether the Request has already expired.
//
// MVP-001 S7: the payment authorization form posts exactly the Request id;
// the server sends the client to the payment provider's hosted page, or
// answers one fixed message.

import { useActionState, useState } from "react";

import { INITIAL_AUTHORIZE_STATE } from "../../../../src/application/client-payments.ts";
import { INITIAL_WITHDRAW_STATE } from "../../../../src/application/consultation-request.ts";
import {
  Alert,
  Button,
  Cluster,
  Stack,
  SubmitButton,
} from "../../../../src/presentation/design-system.tsx";
import { authorizeMessage } from "../../../../src/presentation/payment-labels.ts";
import { withdrawMessage } from "../../../../src/presentation/request-labels.ts";
import { AppLink } from "../../../../src/presentation/app-link.tsx";
import { RESCHEDULE_OR_CANCEL_LINK } from "../../../../src/presentation/time-change-labels.ts";
import { authorizePaymentAction, withdrawRequestAction } from "../actions.ts";

// DEV-001 pass 3 (N-C4; CD-B1): the withdrawal is asked for in two steps,
// as the consultation's cancellation: the first button only asks "Withdraw
// your request to …?" with the autofocused way back; the form is sent from
// the second step, which lasts until the next answer.
export function WithdrawRequestForm({
  requestId,
  attorneyFirstName = null,
  consultationHref = null,
}: {
  readonly requestId: string;
  readonly attorneyFirstName?: string | null;
  // DEV-001 release 6 staging fixes (P3, REQ:299): where an accepted
  // Request is rescheduled or cancelled.
  readonly consultationHref?: string | null;
}) {
  const [state, action, pending] = useActionState(
    withdrawRequestAction,
    INITIAL_WITHDRAW_STATE,
  );
  // The answer the confirmation was asked after; a new answer ends it.
  const [confirmingAt, setConfirmingAt] = useState<typeof state | null>(null);
  const message = withdrawMessage(state, attorneyFirstName);
  return (
    <Stack>
      {message === null ? null : (
        <Alert
          tone={message.tone}
          title={message.title}
          role={message.tone === "error" ? "alert" : "status"}
        >
          {message.body}
          {state.status === "not-withdrawable" && consultationHref !== null ? (
            <>
              {" "}
              <AppLink className="link" href={consultationHref}>
                {RESCHEDULE_OR_CANCEL_LINK}
              </AppLink>
            </>
          ) : null}
        </Alert>
      )}
      {state.status === "withdrawn" ||
      state.status === "expired" ? null : confirmingAt === state ? (
        <form action={action}>
          <Stack gap="tight">
            <p className="sm b">
              {`Withdraw your request${attorneyFirstName === null ? "" : ` to ${attorneyFirstName}`}?`}
            </p>
            <p className="sm muted">
              Your held time will be released and the request will be closed.
            </p>
            <input type="hidden" name="request" value={requestId} />
            <Cluster>
              <Button
                variant="primary"
                disabled={pending}
                autoFocus
                onClick={() => setConfirmingAt(null)}
              >
                Keep request
              </Button>
              <SubmitButton variant="secondary" disabled={pending}>
                Withdraw request
              </SubmitButton>
            </Cluster>
          </Stack>
        </form>
      ) : (
        <Cluster>
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() => setConfirmingAt(state)}
          >
            Withdraw request
          </Button>
        </Cluster>
      )}
    </Stack>
  );
}

export function AuthorizePaymentForm({
  requestId,
  label,
}: {
  readonly requestId: string;
  readonly label: string;
}) {
  const [state, action, pending] = useActionState(
    authorizePaymentAction,
    INITIAL_AUTHORIZE_STATE,
  );
  const message = authorizeMessage(state);
  return (
    <Stack>
      {message === null ? null : (
        <Alert
          tone={message.tone}
          title={message.title}
          role={message.tone === "error" ? "alert" : "status"}
        >
          {message.body}
        </Alert>
      )}
      <form action={action}>
        <input type="hidden" name="request" value={requestId} />
        <Cluster>
          <SubmitButton variant="primary" disabled={pending}>
            {label}
          </SubmitButton>
        </Cluster>
      </form>
    </Stack>
  );
}
