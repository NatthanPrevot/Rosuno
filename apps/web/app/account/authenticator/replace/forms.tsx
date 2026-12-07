"use client";

// The replacement authenticator link's forms (DEV-001 release 6, pass 18g;
// owner decision #55).
//
// Start: the server checks the link, removes any authenticator set up
// outside it and starts the ordinary setup, returning the setup key, link
// and QR grid for the attorney's own app. Code: the first 6-digit code
// verifies this session with the new authenticator, and the server then
// redeems the link once. Finish: when the redemption must be asked again
// from a fresh request. Each form carries only the link's token (and the
// code); each shows only the fixed message for the state its action
// returns.

import { useActionState } from "react";

import type {
  ReplacementCodeState,
  ReplacementStartState,
} from "../../../../src/application/authenticator-replacement.ts";
import {
  CODE_FIELD,
  INITIAL_CODE_STATE,
  INITIAL_ENROLLMENT_STATE,
} from "../../../../src/application/totp-step-up.ts";
import { AuthenticatorQr } from "../../../../src/presentation/authenticator-qr.tsx";
import {
  codeMessage,
  enrollmentMessage,
  type StepUpMessage,
} from "../../../../src/presentation/authenticator-labels.ts";
import {
  Alert,
  ButtonLink,
  Cluster,
  Disclosure,
  Stack,
  SubmitButton,
  Text,
  TextField,
} from "../../../../src/presentation/design-system.tsx";
import {
  beginReplacementAction,
  confirmReplacementAction,
  finishReplacementAction,
} from "./actions.ts";

const LINK_MESSAGES: Readonly<Record<string, StepUpMessage>> = Object.freeze({
  expired: {
    tone: "warning",
    title: "This link has expired",
    body: "Contact Rosuno support: they will verify your identity again and send you a new link.",
  },
  used: {
    tone: "information",
    title: "Link already used",
    body: "This link was already used to set up your new authenticator.",
  },
  superseded: {
    tone: "warning",
    title: "A newer reset replaced this link",
    body: "Use the link in the newest email from Rosuno, or contact Rosuno support.",
  },
  not_found: {
    tone: "warning",
    title: "This link is not valid here",
    body: "Make sure you are signed in to the account the email was sent to, and open the whole link from the newest email.",
  },
});

function Message({ message }: { readonly message: StepUpMessage | null }) {
  if (message === null) {
    return null;
  }
  return (
    <Alert
      tone={message.tone}
      title={message.title}
      role={message.tone === "information" ? "status" : "alert"}
    >
      {message.body}
    </Alert>
  );
}

function startMessage(state: ReplacementStartState): StepUpMessage | null {
  return state.status === "link"
    ? LINK_MESSAGES[state.link]
    : enrollmentMessage(state);
}

function codeStateMessage(state: ReplacementCodeState): StepUpMessage | null {
  switch (state.status) {
    case "link":
      return LINK_MESSAGES[state.link];
    case "redeemed":
      return null;
    case "finish":
      return {
        tone: "information",
        title: "One more step",
        body: "Your code was accepted. Select Finish to make this authenticator the one that counts for two-step sign-in.",
      };
    default:
      return codeMessage(state);
  }
}

function groupedKey(keyText: string): string {
  return (keyText.match(/.{1,4}/g) ?? []).join(" ");
}

export function ReplacementForms({ token }: { readonly token: string }) {
  const [setup, startAction, starting] = useActionState(
    beginReplacementAction,
    INITIAL_ENROLLMENT_STATE as ReplacementStartState,
  );
  const [code, confirmAction, confirming] = useActionState(
    confirmReplacementAction,
    INITIAL_CODE_STATE as ReplacementCodeState,
  );
  const [finish, finishAction, finishing] = useActionState(
    finishReplacementAction,
    INITIAL_CODE_STATE as ReplacementCodeState,
  );
  if (code.status === "redeemed" || finish.status === "redeemed") {
    return (
      <Stack>
        <Alert tone="success" title="New authenticator set up" role="status">
          Your new authenticator app now confirms your sign-ins. The link has
          been used and no longer works.
        </Alert>
        <Cluster>
          <ButtonLink variant="primary" href="/attorney/dashboard">
            Continue
          </ButtonLink>
        </Cluster>
      </Stack>
    );
  }
  if (code.status === "finish") {
    return (
      <form action={finishAction}>
        <input type="hidden" name="token" value={token} />
        <Stack>
          <Message message={codeStateMessage(finish)} />
          <Message
            message={finish.status === "idle" ? codeStateMessage(code) : null}
          />
          <Cluster>
            <SubmitButton
              variant="primary"
              disabled={finishing}
              aria-busy={finishing ? true : undefined}
            >
              Finish
            </SubmitButton>
          </Cluster>
        </Stack>
      </form>
    );
  }
  if (setup.status !== "pending") {
    return (
      <Stack>
        <Message message={startMessage(setup)} />
        <Text tone="muted">
          Have your authenticator app ready on your phone. Starting removes any
          authenticator set up since the reset.
        </Text>
        <form action={startAction}>
          <input type="hidden" name="token" value={token} />
          <Cluster>
            <SubmitButton
              variant="primary"
              disabled={starting}
              aria-busy={starting ? true : undefined}
            >
              Set up my new authenticator app
            </SubmitButton>
          </Cluster>
        </form>
      </Stack>
    );
  }
  return (
    <Stack>
      <section className="rz-mfa__step" aria-labelledby="replace-scan-title">
        <h2 className="rz-mfa__title" id="replace-scan-title">
          <span className="sn" aria-hidden="true">
            1
          </span>
          <span>
            {setup.qr === null
              ? "Add Rosuno to your authenticator app"
              : "Scan this code with your authenticator app"}
          </span>
        </h2>
        {setup.qr === null ? null : (
          <div className="rz-mfa__tile">
            <AuthenticatorQr
              qr={setup.qr}
              label="QR code that adds your Rosuno account to an authenticator app"
            />
          </div>
        )}
        <a className="btn btn-line rz-mfa__open" href={setup.uri}>
          Open in authenticator app
        </a>
        <Disclosure
          summary="Can't scan? Enter a setup key instead"
          open={setup.qr === null}
        >
          <Stack gap="tight">
            <div className="row rz-mfa__key">
              <input
                className="inp rz-mfa__keyfield"
                id="replacement-setup-key"
                aria-label="Setup key"
                value={groupedKey(setup.secret)}
                readOnly
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </div>
            <p className="xs subtle">
              Keep this key private: anyone who has it can produce your codes.
              It is shown only on this screen.
            </p>
          </Stack>
        </Disclosure>
      </section>
      <section className="rz-mfa__step" aria-labelledby="replace-code-title">
        <h2 className="rz-mfa__title" id="replace-code-title">
          <span className="sn" aria-hidden="true">
            2
          </span>
          <span>Enter the 6-digit code</span>
        </h2>
        <Message message={codeStateMessage(code)} />
        <form action={confirmAction}>
          <input type="hidden" name="token" value={token} />
          <input type="hidden" name="to" value="attorney" />
          <Stack>
            <TextField
              id="replacement-code"
              name={CODE_FIELD}
              label="6-digit code"
              hint="Your app shows a new code for Rosuno every 30 seconds. Enter the one it shows now."
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              required
              errors={
                code.status === "invalid" ? code.fieldErrors.code : undefined
              }
            />
            <Cluster>
              <SubmitButton
                variant="primary"
                disabled={confirming}
                aria-busy={confirming ? true : undefined}
              >
                Confirm code
              </SubmitButton>
            </Cluster>
          </Stack>
        </form>
      </section>
    </Stack>
  );
}
