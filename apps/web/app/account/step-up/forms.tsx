"use client";

// Step-up form (MVP-001 S2).
//
// Posts one code from the account's authenticator app. The server finds the
// account's one verified factor itself; the only other field names which of
// the principal's own workspaces to return to, and the server checks it
// against a fixed allowlist. The form shows only the fixed message for the
// state the action returns.

import { useActionState } from "react";

import {
  CODE_FIELD,
  DESTINATION_FIELD,
  INITIAL_CODE_STATE,
} from "../../../src/application/totp-step-up.ts";
import { codeMessage } from "../../../src/presentation/authenticator-labels.ts";
import {
  ActionDestination,
  Alert,
  Cluster,
  Stack,
  SubmitButton,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import { confirmStepUp } from "../actions.ts";

// DEV-001 (hosted E2E D2): the form posts back what the page was asked to
// return to (a page inside the served workspace, or the kind); the server
// checks it again before using it.
export function StepUpForm({ to }: { readonly to: string }) {
  const [state, formAction, pending] = useActionState(
    confirmStepUp,
    INITIAL_CODE_STATE,
  );
  const message = codeMessage(state);
  return (
    <Stack>
      {/* DEV-001 release 6 (pass 17a): a confirmed code opens the page the
          server answered with. */}
      <ActionDestination
        to={state.status === "verified" ? state.destination : null}
      />
      {message === null ? null : (
        <Alert
          tone={message.tone}
          title={message.title}
          role={message.tone === "information" ? "status" : "alert"}
        >
          {message.body}
        </Alert>
      )}
      <form action={formAction}>
        <input type="hidden" name={DESTINATION_FIELD} value={to} />
        <Stack>
          <TextField
            id="step-up-code"
            name={CODE_FIELD}
            label="6-digit code"
            hint="The code your authenticator app shows now for this account."
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            required
            errors={
              state.status === "invalid" ? state.fieldErrors.code : undefined
            }
          />
          <Cluster>
            <SubmitButton variant="primary" disabled={pending}>
              Confirm code
            </SubmitButton>
          </Cluster>
        </Stack>
      </form>
    </Stack>
  );
}
