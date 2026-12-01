"use client";

import { use, useActionState, useState, type FormEvent } from "react";

import { INITIAL_SIGN_IN_STATE } from "../../src/application/authentication-entry.ts";
import type { FieldErrors } from "../../src/application/form-operation.ts";
import {
  CONTINUATION_FIELD,
  continuationOf,
} from "../../src/application/sign-in-continuation.ts";
import {
  Alert,
  Eyebrow,
  Heading,
  Stack,
  SubmitButton,
  Surface,
  Text,
  TextField,
  TextLink,
} from "../../src/presentation/design-system.tsx";
import { AuthFrame, asideOf } from "../../src/presentation/auth-frame.tsx";
import { keepEntries } from "../../src/presentation/form-entries.ts";
import { ResendConfirmation } from "../../src/presentation/registration-feedback.tsx";
import { signInEntryOf } from "../../src/presentation/sign-in-entry.ts";
import { resendConfirmation } from "../sign-up/actions.ts";
import { signIn } from "./actions.ts";

// Sign-in entry for an existing account. The server action decides the
// outcome; this page shows only the fixed message for the state it returns.
// After each submission the email address stays as typed and the password
// is cleared.
// MVP-001 S5: the one query value read, continuation, may name the attorney
// selection page with its own checked parameters; only that rebuilt path is
// posted back with the form, and the server checks it again before it
// continues there after sign-in (anything else returns to the home page).
// DEV-001 pass 7 (PASS6-SPEC §4 row 28; Auth.dc.html): the design's card:
// "Forgot password?" beside the password label, a full-width Sign in, and
// the sign-up question below; with a selection continuation the heading and
// lead say the request's choices are kept. Each text is the fixed copy of
// the checked continuation (src/presentation/sign-in-entry.ts); the header's
// logo returns home.
//
// DEV-001 release 4: when the provider refuses a correct password because
// the email address is not confirmed yet (it says so only after the right
// password, so nobody else learns anything), the page says so and offers
// another confirmation email for the address typed in this browser, through
// the registration's own resend action (its own abuse limits and one neutral
// answer). The address is read from the form's email field when it is
// submitted, for that offer only; the password never is.
//
// DEV-001 release 4 (pass 15c; the owner's directive: administrators never
// appear as clients while signing in): the plain card is role-neutral
// ("Sign in to Rosuno") beside the neutral statement; the checked
// continuation's fixed copy chooses another statement only for a booking or
// the application (asideOf). With a booking continuation, "Create an
// account" carries it to the sign-up page (rebuilt from the checked path).
export default function SignInPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly continuation?: string | string[];
  }>;
}) {
  const continuation = continuationOf(use(searchParams).continuation);
  const [state, formAction, pending] = useActionState(
    signIn,
    INITIAL_SIGN_IN_STATE,
  );
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);
  const fieldErrors: FieldErrors =
    state.status === "invalid" ? state.fieldErrors : {};
  // The address as typed, for the confirmation offer only.
  const rememberEmail = (event: FormEvent<HTMLFormElement>) => {
    const email = event.currentTarget.elements.namedItem("email");
    setSubmittedEmail(
      email instanceof HTMLInputElement ? email.value.trim() : null,
    );
  };
  // DEV-001 pass 7: the design's heading, lead and sign-up link.
  const entry = signInEntryOf(continuation);
  return (
    <AuthFrame aside={asideOf(entry.audience)}>
      <Surface emphasis="raised" labelledBy="sign-in-title">
        <Stack>
          <Eyebrow>Rosuno</Eyebrow>
          <Heading as="h1" size="lg" id="sign-in-title">
            {entry.title}
          </Heading>
          <Text tone="muted">{entry.lead}</Text>
          {state.status === "rejected" ? (
            <Alert tone="error" title="Sign-in failed" role="alert">
              The email address or password was not accepted. Check them and try
              again.
            </Alert>
          ) : null}
          {state.status === "unconfirmed" ? (
            <Alert
              tone="warning"
              title="Confirm your email address first"
              role="alert"
            >
              Your email address hasn&apos;t been confirmed yet. Open the
              confirmation link in the email from Rosuno, or ask for a new one.
            </Alert>
          ) : null}
          {state.status === "unconfirmed" && !pending ? (
            <ResendConfirmation
              id="sign-in-resend"
              action={resendConfirmation}
              email={submittedEmail}
              coolingDown={false}
            />
          ) : null}
          {state.status === "throttled" ? (
            <Alert tone="error" title="Too many attempts" role="alert">
              Too many sign-in attempts have been made. Please wait a while and
              try again later.
            </Alert>
          ) : null}
          {state.status === "unavailable" ? (
            <Alert tone="error" title="Sign-in is unavailable" role="alert">
              Sign-in could not be completed right now. Please try again later.
            </Alert>
          ) : null}
          {state.status === "uncertain" ? (
            <Alert
              tone="warning"
              title="Sign-in could not be confirmed"
              role="alert"
            >
              Sign-in did not complete, and this browser may still be signed in.
              Return to the home page to check, and sign out there if it shows
              you as signed in.
            </Alert>
          ) : null}
          {state.status === "invalid" ? (
            <Alert tone="error" title="Check the form" role="alert">
              Some details need attention before you can sign in.
            </Alert>
          ) : null}
          <form
            action={formAction}
            onSubmit={rememberEmail}
            onReset={keepEntries(["email"])}
          >
            {continuation === null ? null : (
              <input
                type="hidden"
                name={CONTINUATION_FIELD}
                value={continuation}
              />
            )}
            <Stack>
              <TextField
                id="sign-in-email"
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
                id="sign-in-password"
                name="password"
                label="Password"
                labelAside={
                  <TextLink href="/forgot-password" size="xs">
                    Forgot password?
                  </TextLink>
                }
                type="password"
                autoComplete="current-password"
                required
                errors={fieldErrors.password}
              />
              <SubmitButton variant="primary" disabled={pending} block>
                Sign in
              </SubmitButton>
            </Stack>
          </form>
          <Text tone="muted">
            {entry.switchQuestion}{" "}
            <TextLink href={entry.switchHref}>{entry.switchLabel}</TextLink>
          </Text>
        </Stack>
      </Surface>
    </AuthFrame>
  );
}
