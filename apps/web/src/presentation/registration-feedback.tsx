"use client";

// Registration feedback (DEV-001 release 4): what the sign-up page shows in
// place of its form once the neutral answer arrives, and the request for
// another confirmation email that it and the sign-in page offer.
//
// Presentation only. The panel echoes the address exactly as the person
// typed it in this browser (the server never echoes it) and claims nothing:
// every sentence holds whether or not an account exists, is waiting for
// confirmation, or was sent anything, as the registration's own answer does.
// The resend form posts one field, the email address, to the server action
// the page hands in; the server validates it, applies the registration's
// abuse limits and answers the same neutral result for every address. The
// 60-second wait between requests is a courtesy kept in this browser only;
// the server's limits apply whatever the browser does. Nothing is stored,
// and nothing writes an inline style.

import { useActionState, useEffect, useState } from "react";

import {
  INITIAL_RESEND_STATE,
  type ResendState,
} from "../application/client-registration.ts";
import {
  selectionContinuationOf,
  signInPathWith,
} from "../application/sign-in-continuation.ts";
import {
  Button,
  Icon,
  SubmitButton,
  TextField,
  TextLink,
} from "./design-system.tsx";

// How long the browser waits before offering another request.
export const RESEND_COOLDOWN_SECONDS = 60;

type ResendAction = (
  previous: ResendState,
  formData: FormData,
) => Promise<ResendState>;

function secondsUntil(readyAt: number | null, now: number): number {
  return readyAt === null ? 0 : Math.max(0, Math.ceil((readyAt - now) / 1000));
}

// The request for another confirmation email. With the address known (the
// one this browser just submitted), it is posted as the form's one hidden
// field; otherwise the person types it.
export function ResendConfirmation({
  id,
  action,
  email,
  coolingDown,
}: {
  readonly id: string;
  readonly action: ResendAction;
  readonly email: string | null;
  // Whether an email was asked for a moment ago, so the wait starts now.
  readonly coolingDown: boolean;
}) {
  const [readyAt, setReadyAt] = useState<number | null>(() =>
    coolingDown ? Date.now() + RESEND_COOLDOWN_SECONDS * 1000 : null,
  );
  const [now, setNow] = useState(() => Date.now());
  const [state, formAction, pending] = useActionState(
    async (previous: ResendState, formData: FormData) => {
      const next = await action(previous, formData);
      if (next.status === "requested") {
        setReadyAt(Date.now() + RESEND_COOLDOWN_SECONDS * 1000);
      }
      return next;
    },
    INITIAL_RESEND_STATE,
  );
  useEffect(() => {
    if (readyAt === null) {
      return undefined;
    }
    setNow(Date.now());
    const timer = setInterval(() => {
      const tick = Date.now();
      setNow(tick);
      if (tick >= readyAt) {
        clearInterval(timer);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [readyAt]);
  const wait = secondsUntil(readyAt, now);
  return (
    <form action={formAction} className="rz-resend">
      {email === null ? (
        <TextField
          id={`${id}-email`}
          name="email"
          label="Email address"
          type="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          required
          errors={
            state.status === "invalid" ? state.fieldErrors.email : undefined
          }
        />
      ) : (
        <input type="hidden" name="email" value={email} />
      )}
      <div className="row rz-resend__row">
        <SubmitButton
          variant="secondary"
          disabled={pending || wait > 0}
          aria-busy={pending ? true : undefined}
          aria-describedby={wait > 0 ? `${id}-wait` : undefined}
        >
          Resend confirmation email
        </SubmitButton>
        {wait > 0 ? (
          <span className="xs subtle" id={`${id}-wait`}>
            {`You can ask for another email in ${wait} ${wait === 1 ? "second" : "seconds"}.`}
          </span>
        ) : null}
      </div>
      <div role="status" className="rz-resend__result">
        {state.status === "requested" ? (
          <p className="sm rz-resend__note">
            <Icon name="check" />
            <span>
              If this address is waiting for confirmation, a new email with a
              confirmation link will be sent to it. It can take a few minutes to
              arrive.
            </span>
          </p>
        ) : null}
        {state.status === "unavailable" ? (
          <p className="sm rz-resend__note" data-tone="error">
            <Icon name="error" />
            <span>
              Another email can&apos;t be requested right now. Please try again
              later.
            </span>
          </p>
        ) : null}
      </div>
    </form>
  );
}

// Moves focus to the panel's heading when the panel appears, and brings it
// into view. A module-level function, so React calls it once on mount.
function focusOnArrival(node: HTMLHeadingElement | null): void {
  if (node !== null) {
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: "start" });
  }
}

// The panel that replaces the sign-up form once the neutral answer arrives.
export function RegistrationSent({
  titleId,
  email,
  attorney,
  continuation = null,
  resend,
  onUseDifferentEmail,
}: {
  readonly titleId: string;
  // The address as typed in this browser, or null when it is not known
  // (the page was submitted without scripts).
  readonly email: string | null;
  readonly attorney: boolean;
  // DEV-001 pass 15c: the checked booking continuation the client's sign-up
  // keeps, or null. The panel offers to continue the request once the
  // address is confirmed (the selection page decides its own access and
  // asks a signed-out visitor to sign in, keeping the request), and the
  // sign-in link carries it; both are rebuilt from the checked path again.
  readonly continuation?: string | null;
  readonly resend: ResendAction;
  readonly onUseDifferentEmail: () => void;
}) {
  // DEV-001 release 6 (pass 17a): the way back to the request stays a plain
  // anchor, a full navigation on purpose: the account was confirmed in
  // another tab, so every session-aware frame of the next page is drawn
  // afresh.
  const resume = attorney ? null : selectionContinuationOf(continuation);
  return (
    <div className="rz-auth-sent">
      <span className="rz-auth-sent__icon" aria-hidden="true">
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="3" y="5" width="18" height="14" rx="2.5" />
          <path d="m4 7 8 6 8-6" />
        </svg>
      </span>
      <p className="kicker">{attorney ? "Apply to join" : "Sign up"}</p>
      <h1 className="h2" id={titleId} tabIndex={-1} ref={focusOnArrival}>
        Check your email
      </h1>
      <p className="body muted">
        If{" "}
        {email === null ? (
          "the address you entered"
        ) : (
          <strong className="rz-auth-sent__address">{email}</strong>
        )}{" "}
        can be used for a new Rosuno account, an email with a confirmation link
        will arrive there.
      </p>
      <ol className="rz-auth-sent__steps">
        <li>
          <span className="sn" aria-hidden="true">
            1
          </span>
          <span>Open the email from Rosuno.</span>
        </li>
        <li>
          <span className="sn" aria-hidden="true">
            2
          </span>
          <span>Select the confirmation link, then confirm on the page.</span>
        </li>
        <li>
          <span className="sn" aria-hidden="true">
            3
          </span>
          <span>
            {attorney
              ? "You’ll continue to your attorney application."
              : resume !== null
                ? "Come back here and continue your request: your attorney and consultation choices are kept."
                : "You’ll continue to your Rosuno account."}
          </span>
        </li>
      </ol>
      {resume === null ? null : (
        <div className="rz-auth-sent__resume">
          <a className="btn btn-ink" href={resume}>
            I’ve confirmed — continue my request
          </a>
        </div>
      )}
      <section
        className="rz-auth-sent__help"
        aria-labelledby={`${titleId}-help`}
      >
        <h2 className="sm l-fw600" id={`${titleId}-help`}>
          No email yet?
        </h2>
        <ul className="rz-auth-sent__tips">
          <li>Wait a minute or two: it can take a little while to arrive.</li>
          <li>Check your spam or junk folder.</li>
          <li>Make sure the address above is the one you meant.</li>
        </ul>
        <ResendConfirmation
          id={`${titleId}-resend`}
          action={resend}
          email={email}
          coolingDown
        />
      </section>
      <div className="row rz-auth-sent__actions">
        <Button variant="tertiary" onClick={onUseDifferentEmail}>
          Use a different email
        </Button>
      </div>
      <p className="sm muted">
        Already have an account?{" "}
        <TextLink
          href={
            attorney
              ? "/sign-in?continuation=%2Fattorney%2Fapply"
              : signInPathWith(continuation)
          }
        >
          Sign in
        </TextLink>{" "}
        · <TextLink href="/forgot-password">Reset password</TextLink>
      </p>
    </div>
  );
}
