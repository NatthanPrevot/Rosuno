"use client";

// Authenticator setup forms (MVP-001 S2).
//
// The first form asks the server to start a setup; the server creates the
// factor and returns its setup key and setup link. The second form posts the
// first code from that app; the server finds the one pending setup itself,
// and the only other field names which of the principal's own workspaces to
// return to. Each shows only the fixed message for the state its action
// returns. Starting again is a fresh load of this page, so a setup key never
// travels back to the server.
//
// DEV-001 release 4: the setup in plain words, in the order a person needs
// it: (1) scan the QR code, which the browser draws from the module grid
// the server read strictly from the provider's picture (no QR code when that
// picture could not be read); on a phone, "Open in authenticator app", the
// validated otpauth:// setup link itself; "Can't scan? Enter a setup key
// instead", a closed disclosure with the key in groups of four and a Copy
// button (open from the start when there is no QR code); then (2) the
// 6-digit code. Copying uses the browser's own clipboard; nothing is sent.

import { useActionState, useState } from "react";

import {
  ACCOUNT_PAGES,
  type PrincipalKind,
} from "../../../src/application/session-assurance.ts";
import {
  CODE_FIELD,
  DESTINATION_FIELD,
  ENROLLMENT_INTENT,
  INITIAL_CODE_STATE,
  INITIAL_ENROLLMENT_STATE,
} from "../../../src/application/totp-step-up.ts";
import { AuthenticatorQr } from "../../../src/presentation/authenticator-qr.tsx";
import {
  codeMessage,
  enrollmentMessage,
  type StepUpMessage,
} from "../../../src/presentation/authenticator-labels.ts";
import {
  ActionDestination,
  Alert,
  Button,
  ButtonLink,
  Cluster,
  Disclosure,
  Stack,
  SubmitButton,
  Text,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import { confirmEnrollment, startEnrollment } from "../actions.ts";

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

// The setup key in groups of four, as authenticator apps show it.
function groupedKey(keyText: string): string {
  return (keyText.match(/.{1,4}/g) ?? []).join(" ");
}

// Copies the setup key with the browser's own clipboard; where that is not
// available, the key is selected so it can be copied by hand.
function CopyKey({ keyText }: { readonly keyText: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(keyText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      const field = document.getElementById("authenticator-setup-key");
      if (field instanceof HTMLInputElement) {
        field.focus();
        field.select();
      }
    }
  };
  return (
    <>
      <Button variant="secondary" onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </Button>
      <span className="sr-only" role="status">
        {copied ? "Setup key copied" : ""}
      </span>
    </>
  );
}

// DEV-001 pass 7: the code form posts back what the page was asked to return
// to (a page inside the served workspace, or the kind); the server checks it
// again before using it.
export function EnrollmentForms({
  kind,
  to,
}: {
  readonly kind: PrincipalKind;
  readonly to: string;
}) {
  const [setup, startAction, starting] = useActionState(
    startEnrollment,
    INITIAL_ENROLLMENT_STATE,
  );
  const [code, confirmAction, confirming] = useActionState(
    confirmEnrollment,
    INITIAL_CODE_STATE,
  );
  if (setup.status !== "pending") {
    return (
      <Stack>
        <Message message={enrollmentMessage(setup)} />
        <ol className="rz-mfa__plan">
          <li>
            <span className="sn" aria-hidden="true">
              1
            </span>
            <span>
              <b>Have an authenticator app ready</b> on your phone. If you
              don&apos;t have one yet, install one from your app store.
            </span>
          </li>
          <li>
            <span className="sn" aria-hidden="true">
              2
            </span>
            <span>
              <b>Scan the code</b> Rosuno shows you next.
            </span>
          </li>
          <li>
            <span className="sn" aria-hidden="true">
              3
            </span>
            <span>
              <b>Enter the 6-digit code</b> your app then shows.
            </span>
          </li>
        </ol>
        <form action={startAction}>
          <input
            type="hidden"
            name={ENROLLMENT_INTENT.field}
            value={ENROLLMENT_INTENT.value}
          />
          <Cluster>
            <SubmitButton
              variant="primary"
              disabled={starting}
              aria-busy={starting ? true : undefined}
            >
              Set up an authenticator app
            </SubmitButton>
          </Cluster>
        </form>
      </Stack>
    );
  }
  return (
    <Stack>
      <section className="rz-mfa__step" aria-labelledby="mfa-scan-title">
        <h2 className="rz-mfa__title" id="mfa-scan-title">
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
          <>
            <Text tone="muted">
              In your app, choose to add an account, then point your phone at
              this code.
            </Text>
            <div className="rz-mfa__tile">
              <AuthenticatorQr
                qr={setup.qr}
                label="QR code that adds your Rosuno account to an authenticator app"
              />
            </div>
          </>
        )}
        <a className="btn btn-line rz-mfa__open" href={setup.uri}>
          Open in authenticator app
        </a>
        <Disclosure
          summary="Can't scan? Enter a setup key instead"
          open={setup.qr === null}
        >
          <Stack gap="tight">
            <Text tone="muted">
              In your app, choose to enter a key, then type or paste this one.
              If it asks, choose a time-based code.
            </Text>
            <div className="row rz-mfa__key">
              <input
                className="inp rz-mfa__keyfield"
                id="authenticator-setup-key"
                aria-label="Setup key"
                value={groupedKey(setup.secret)}
                readOnly
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
              />
              <CopyKey keyText={setup.secret} />
            </div>
            <p className="xs subtle">
              Keep this key private: anyone who has it can produce your codes.
              It is shown only on this screen.
            </p>
          </Stack>
        </Disclosure>
      </section>
      <section className="rz-mfa__step" aria-labelledby="mfa-code-title">
        <h2 className="rz-mfa__title" id="mfa-code-title">
          <span className="sn" aria-hidden="true">
            2
          </span>
          <span>Enter the 6-digit code</span>
        </h2>
        <Message message={codeMessage(code)} />
        {/* DEV-001 release 6 (pass 17a): a confirmed code opens the page the
            server answered with. */}
        <ActionDestination
          to={code.status === "verified" ? code.destination : null}
        />
        <form action={confirmAction}>
          <input type="hidden" name={DESTINATION_FIELD} value={to} />
          <Stack>
            <TextField
              id="authenticator-setup-code"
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
              <ButtonLink
                variant="tertiary"
                href={ACCOUNT_PAGES[kind].security}
              >
                Start again
              </ButtonLink>
            </Cluster>
          </Stack>
        </form>
      </section>
    </Stack>
  );
}
