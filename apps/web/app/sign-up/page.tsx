"use client";

import { use, useActionState, useState } from "react";

import {
  AGREEMENT_FIELD,
  AGREEMENT_VALUE,
  INITIAL_REGISTRATION_STATE,
  REGISTRATION_PATH_FIELD,
} from "../../src/application/client-registration.ts";
import type { FieldErrors } from "../../src/application/form-operation.ts";
import {
  Alert,
  Button,
  ButtonLink,
  Choice,
  Cluster,
  Columns,
  Eyebrow,
  Heading,
  Icon,
  Stack,
  Surface,
  Text,
  TextField,
} from "../../src/presentation/design-system.tsx";
import {
  ATTORNEY_AUTH_ASIDE,
  AuthFrame,
} from "../../src/presentation/auth-frame.tsx";
import { keepEntries } from "../../src/presentation/form-entries.ts";
import { register } from "./actions.ts";

// Registration entry. The server action decides the outcome; this page
// shows only the fixed message for the state it returns. The two show and
// hide controls change only how each password is displayed: values stay in
// their own fields, so password managers, autofill, and copy and paste work
// as usual, and nothing is kept in page state. After each submission the
// names, email address and acknowledgment stay as entered, and both
// passwords are cleared.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, Auth sign-up,
// For attorneys and Apply): two entries over the same secure registration
// action, fields and fixed messages. The default is the client entry
// (/sign-up); the attorney entry (/sign-up?path=attorney, the one query
// value read, reached from For attorneys and Apply to join) has its own
// attorney copy and posts the registration path hint "attorney", which the
// centralized routing reads once the email address is confirmed to start the
// attorney application. The hint confers nothing: no verification,
// eligibility or bookability, and the application decides afresh on its own.
// Both entries take the design's first and last names (the account's display
// name) and its required acknowledgment of the Terms and Privacy notice,
// whose final wording is pending counsel (the design's placeholder), checked
// again on the server.
export default function SignUpPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly path?: string | string[];
  }>;
}) {
  const attorneyPath = use(searchParams).path === "attorney";
  const [state, formAction, pending] = useActionState(
    register,
    INITIAL_REGISTRATION_STATE,
  );
  const [passwordShown, setPasswordShown] = useState(false);
  const [confirmationShown, setConfirmationShown] = useState(false);
  const fieldErrors: FieldErrors =
    state.status === "invalid" ? state.fieldErrors : {};
  const agreementErrors = fieldErrors[AGREEMENT_FIELD] ?? [];
  return (
    <AuthFrame aside={attorneyPath ? ATTORNEY_AUTH_ASIDE : undefined}>
      <Surface emphasis="raised" labelledBy="sign-up-title">
        <Stack>
          <Eyebrow>{attorneyPath ? "Apply to join" : "Sign up"}</Eyebrow>
          <Heading as="h1" size="lg" id="sign-up-title">
            {attorneyPath
              ? "Create your attorney account"
              : "Create your account"}
          </Heading>
          {attorneyPath ? (
            <Text tone="muted">
              Start with your Rosuno account. Once you confirm your email
              address, you&apos;ll continue to the attorney application.
              Creating an account doesn&apos;t verify you or make you visible to
              clients: your application is reviewed separately.
            </Text>
          ) : (
            <Text tone="muted">
              You&apos;ll use it to send requests and manage your consultations.
              We will ask you to confirm your email address before your account
              can be used.
            </Text>
          )}
          {state.status === "submitted" ? (
            <Alert tone="information" title="Check your email" role="status">
              If this email address can be used for a new account, look for a
              confirmation link from Rosuno. Delivery isn&apos;t guaranteed, and
              nothing is active until you use the link. If no email arrives, you
              may already have an account: try signing in.
            </Alert>
          ) : null}
          {state.status === "submitted" && attorneyPath ? (
            <Alert tone="information" title="Your next step as an attorney">
              Confirm your email address. The link brings you back to Rosuno,
              where you&apos;ll start your attorney application.
            </Alert>
          ) : null}
          {state.status === "unavailable" ? (
            <Alert
              tone="error"
              title="Account creation is unavailable"
              role="alert"
            >
              Account creation isn&apos;t available right now. Please try again
              later.
            </Alert>
          ) : null}
          {state.status === "invalid" ? (
            <Alert tone="error" title="Check the form" role="alert">
              Some details need attention before you can create an account.
            </Alert>
          ) : null}
          <form
            action={formAction}
            onReset={keepEntries([
              "first_name",
              "last_name",
              "email",
              AGREEMENT_FIELD,
            ])}
          >
            {attorneyPath ? (
              <input
                type="hidden"
                name={REGISTRATION_PATH_FIELD}
                value="attorney"
              />
            ) : null}
            <Stack>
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
                type={passwordShown ? "text" : "password"}
                autoComplete="new-password"
                autoCapitalize="none"
                spellCheck={false}
                required
                hint="Use at least 15 characters. Emojis aren't allowed."
                errors={fieldErrors.password}
              />
              <Cluster>
                <Button
                  variant="tertiary"
                  aria-controls="sign-up-password"
                  onClick={() => setPasswordShown(!passwordShown)}
                >
                  {passwordShown ? "Hide password" : "Show password"}
                </Button>
              </Cluster>
              <TextField
                id="sign-up-confirm-password"
                name="confirm_password"
                label="Confirm password"
                type={confirmationShown ? "text" : "password"}
                autoComplete="new-password"
                autoCapitalize="none"
                spellCheck={false}
                required
                errors={fieldErrors.confirm_password}
              />
              <Cluster>
                <Button
                  variant="tertiary"
                  aria-controls="sign-up-confirm-password"
                  onClick={() => setConfirmationShown(!confirmationShown)}
                >
                  {confirmationShown
                    ? "Hide confirm password"
                    : "Show confirm password"}
                </Button>
              </Cluster>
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
                    <a className="link sm" href="/terms">
                      Terms
                    </a>{" "}
                    and{" "}
                    <a className="link sm" href="/privacy">
                      Privacy notice
                    </a>{" "}
                    <span className="ph">[final text pending counsel]</span>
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
              <Cluster>
                <Button variant="primary" type="submit" disabled={pending}>
                  Create account
                </Button>
                <ButtonLink
                  variant="secondary"
                  href={
                    attorneyPath
                      ? "/sign-in?continuation=%2Fattorney%2Fapply"
                      : "/sign-in"
                  }
                >
                  Sign in instead
                </ButtonLink>
                <ButtonLink variant="tertiary" href="/">
                  Return to the home page
                </ButtonLink>
              </Cluster>
            </Stack>
          </form>
          {attorneyPath ? (
            <Text tone="muted">
              Already have a Rosuno account? Sign in with it instead, and
              you&apos;ll continue to the attorney application.
            </Text>
          ) : (
            <Text tone="muted">Are you an attorney?</Text>
          )}
          <Cluster>
            {attorneyPath ? (
              <ButtonLink variant="tertiary" href="/sign-up">
                Looking for legal help? Create a client account
              </ButtonLink>
            ) : (
              <ButtonLink variant="tertiary" href="/sign-up?path=attorney">
                Apply to join as an attorney
              </ButtonLink>
            )}
          </Cluster>
        </Stack>
      </Surface>
    </AuthFrame>
  );
}
