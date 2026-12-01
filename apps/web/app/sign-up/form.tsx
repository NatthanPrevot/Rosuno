"use client";

import { useActionState, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import {
  AGREEMENT_FIELD,
  AGREEMENT_VALUE,
  INITIAL_REGISTRATION_STATE,
  REGISTRATION_PATH_FIELD,
} from "../../src/application/client-registration.ts";
import type { FieldErrors } from "../../src/application/form-operation.ts";
import { signInPathWith } from "../../src/application/sign-in-continuation.ts";
import {
  Alert,
  AppLink,
  Button,
  Choice,
  Columns,
  Heading,
  Icon,
  Stack,
  SubmitButton,
  Surface,
  Text,
  TextField,
  TextLink,
} from "../../src/presentation/design-system.tsx";
import { AuthFrame } from "../../src/presentation/auth-frame.tsx";
import { keepEntries } from "../../src/presentation/form-entries.ts";
import { RegistrationSent } from "../../src/presentation/registration-feedback.tsx";
import { register, resendConfirmation } from "./actions.ts";

// Registration entry. The server action decides the outcome; this page
// shows only the fixed message for the state it returns. The two show and
// hide controls change only how each password is displayed: values stay in
// their own fields, so password managers, autofill, and copy and paste work
// as usual, and nothing is kept in page state. After each submission the
// names, email address and acknowledgment stay as entered, and both
// passwords are cleared.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, Auth sign-up,
// For attorneys and Apply) over the same secure registration action, fields
// and fixed messages. The one query value read, path, only chooses which
// card starts selected (path=attorney, reached from For attorneys and Apply
// to join). DEV-001 release 4: two selection cards at the top, "I need legal
// help" and "I'm an attorney", post the registration path hint ("client" or
// "attorney"), which the centralized routing reads once the email address is
// confirmed to start the attorney application. The hint confers nothing: no
// verification, eligibility or bookability, and the application decides
// afresh on its own. The chosen card picks only fixed copy, the aside and
// the sign-in link's continuation. Both entries take the design's first and
// last names (the account's display name) and its required acknowledgment
// of the Terms and Privacy notice, whose final wording is pending counsel
// (the design's placeholder), checked again on the server.
//
// DEV-001 release 4 (registration feedback): while the action runs the
// button says so (aria-busy). The neutral answer replaces the form with the
// panel that echoes the address as typed in this browser (read from the
// form's email field when it is submitted; never a password), gives the
// next steps and offers another confirmation email, a different address and
// sign-in or password recovery. The form stays in the page, hidden, so "Use
// a different email" brings it back with the names and acknowledgment as
// entered.
//
// DEV-001 release 4 (pass 15c; the owner's directive: selection continuations
// survive registration): the one other query value read, continuation, may
// name the attorney selection page with its own checked parameters (a client
// who chose an attorney and then created an account from the sign-in page);
// only the path selectionContinuationOf rebuilds from the checked parts is
// used, and only on the client path. It is never posted with the
// registration (which decides nothing from it) and never stored: the card
// says the choices are kept, the sign-in links carry it back, and the "Check
// your email" panel offers to continue the request once the address is
// confirmed (the confirmation link itself names no destination, P2-006).
//
// DEV-001 release 6 (pass 17c1; the owner's directive of 2026-12-01:
// registration significantly more compact; the account type said clearly
// once, without repeated instructions): the page (page.tsx, a server page)
// chooses the starting path from the query and hands this form the
// environment's note. The card holds the title, one line naming the account
// type with the switch to the other one (the path hint posted as one hidden
// field), the fields, the acknowledgment and the button; no eyebrow, no
// introductory paragraph and no statement beside the card. One Show control
// shows or hides both passwords. The acknowledgment the registration
// requires stays exactly as it is checked on the server; where its wording
// is still the counsel's placeholder, Staging (or development) says so as a
// marked environment note instead of presenting the placeholder as consent
// wording.
export function SignUpForm({
  initialPath,
  continuation,
  environmentNote,
}: {
  readonly initialPath: "client" | "attorney";
  // The checked selection continuation, or null.
  readonly continuation: string | null;
  // DEV-001 release 6 (pass 17c1): whether the page runs on Staging or in
  // development, where the placeholder status of the Terms and Privacy
  // wording is said as an environment note.
  readonly environmentNote: boolean;
}) {
  const [path, setPath] = useState(initialPath);
  const attorneyPath = path === "attorney";
  // The selection continuation belongs to the client path only.
  const selection = attorneyPath ? null : continuation;
  const [state, formAction, pending] = useActionState(
    register,
    INITIAL_REGISTRATION_STATE,
  );
  // DEV-001 release 6 (pass 17c1): one control for both passwords.
  const [passwordShown, setPasswordShown] = useState(false);
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const fieldErrors: FieldErrors =
    state.status === "invalid" ? state.fieldErrors : {};
  const agreementErrors = fieldErrors[AGREEMENT_FIELD] ?? [];
  // A new submission shows the form (and its pending button) until its own
  // answer arrives.
  const checkEmail = state.status === "submitted" && !pending && !editing;
  // The address as typed, for the panel only; nothing else is read.
  const rememberEmail = (event: FormEvent<HTMLFormElement>) => {
    const email = event.currentTarget.elements.namedItem("email");
    setSubmittedEmail(
      email instanceof HTMLInputElement ? email.value.trim() : null,
    );
    setEditing(false);
  };
  const editAddress = () => {
    flushSync(() => setEditing(true));
    const email = document.getElementById("sign-up-email");
    if (email instanceof HTMLInputElement) {
      email.focus();
      email.select();
    }
  };
  return (
    <AuthFrame aside={null}>
      <Surface
        emphasis="raised"
        labelledBy={checkEmail ? "sign-up-check-email-title" : "sign-up-title"}
      >
        {checkEmail ? (
          <RegistrationSent
            titleId="sign-up-check-email-title"
            email={submittedEmail}
            attorney={attorneyPath}
            continuation={selection}
            resend={resendConfirmation}
            onUseDifferentEmail={editAddress}
          />
        ) : null}
        <div hidden={checkEmail}>
          <Stack>
            <Heading as="h1" size="lg" id="sign-up-title">
              {/* DEV-001 release 6 (pass 17c1): the account type is said by
                  the line below, so the heading doesn't repeat it. */}
              {!attorneyPath && selection !== null
                ? "Create an account to send your request"
                : "Create your account"}
            </Heading>
            {/* DEV-001 release 6 (pass 17c1): the account type, said once,
                with the switch to the other one. */}
            <p className="rz-acct-type sm">
              <span className={attorneyPath ? "pill info" : "pill muted"}>
                <i aria-hidden="true"></i>
                {attorneyPath ? "Attorney account" : "Client account"}
              </span>
              <Button
                variant="tertiary"
                onClick={() => setPath(attorneyPath ? "client" : "attorney")}
              >
                {attorneyPath ? "I need legal help instead" : "I'm an attorney"}
              </Button>
            </p>
            {selection !== null ? (
              <Text tone="muted">
                Your attorney and consultation choices are kept.
              </Text>
            ) : null}
            {state.status === "unavailable" ? (
              <Alert
                tone="error"
                title="Account creation is unavailable"
                role="alert"
              >
                Account creation isn&apos;t available right now. Please try
                again later.
              </Alert>
            ) : null}
            {state.status === "invalid" ? (
              <Alert tone="error" title="Check the form" role="alert">
                Some details need attention before you can create an account.
              </Alert>
            ) : null}
            <form
              action={formAction}
              onSubmit={rememberEmail}
              onReset={keepEntries([
                REGISTRATION_PATH_FIELD,
                "first_name",
                "last_name",
                "email",
                AGREEMENT_FIELD,
              ])}
            >
              <Stack>
                <input
                  type="hidden"
                  name={REGISTRATION_PATH_FIELD}
                  value={path}
                />
                <Columns columns="2">
                  <TextField
                    id="sign-up-first-name"
                    name="first_name"
                    label="First name"
                    autoComplete="given-name"
                    required
                    errors={fieldErrors.first_name}
                  />
                  <TextField
                    id="sign-up-last-name"
                    name="last_name"
                    label="Last name"
                    autoComplete="family-name"
                    required
                    errors={fieldErrors.last_name}
                  />
                </Columns>
                <TextField
                  id="sign-up-email"
                  name="email"
                  label="Email address"
                  type="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  errors={fieldErrors.email}
                />
                <TextField
                  id="sign-up-password"
                  name="password"
                  label="Password"
                  labelAside={
                    <Button
                      variant="tertiary"
                      aria-controls="sign-up-password sign-up-confirm-password"
                      aria-label="Show passwords"
                      aria-pressed={passwordShown}
                      onClick={() => setPasswordShown(!passwordShown)}
                    >
                      {passwordShown ? "Hide" : "Show"}
                    </Button>
                  }
                  type={passwordShown ? "text" : "password"}
                  autoComplete="new-password"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  hint="At least 15 characters, no emoji."
                  errors={fieldErrors.password}
                />
                <TextField
                  id="sign-up-confirm-password"
                  name="confirm_password"
                  label="Confirm password"
                  type={passwordShown ? "text" : "password"}
                  autoComplete="new-password"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  errors={fieldErrors.confirm_password}
                />
                <Choice
                  type="checkbox"
                  id="sign-up-agreement"
                  name={AGREEMENT_FIELD}
                  value={AGREEMENT_VALUE}
                  required
                  aria-invalid={agreementErrors.length > 0 ? true : undefined}
                  aria-describedby={
                    agreementErrors.length > 0
                      ? "sign-up-agreement-errors"
                      : undefined
                  }
                  label={
                    <>
                      I agree to the{" "}
                      <AppLink className="link sm" href="/terms">
                        Terms
                      </AppLink>{" "}
                      and{" "}
                      <AppLink className="link sm" href="/privacy">
                        Privacy notice
                      </AppLink>
                    </>
                  }
                />
                {agreementErrors.length > 0 ? (
                  <ul className="rz-errors" id="sign-up-agreement-errors">
                    {agreementErrors.map((message) => (
                      <li className="err" key={message}>
                        <Icon name="error" />
                        <span>{message}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {environmentNote ? (
                  <p className="rz-envnote xs">
                    <span className="rz-envnote__tag">Staging</span>
                    The final Terms and Privacy notice wording is pending
                    counsel; this environment shows placeholder text.
                  </p>
                ) : null}
                <SubmitButton
                  variant="primary"
                  disabled={pending}
                  aria-busy={pending ? true : undefined}
                  block
                >
                  {pending ? "Creating your account…" : "Create account"}
                </SubmitButton>
              </Stack>
            </form>
            <Text tone="muted">
              Already have an account?{" "}
              <TextLink
                href={
                  attorneyPath
                    ? "/sign-in?continuation=%2Fattorney%2Fapply"
                    : signInPathWith(selection)
                }
              >
                Sign in
              </TextLink>
            </Text>
          </Stack>
        </div>
      </Surface>
    </AuthFrame>
  );
}
