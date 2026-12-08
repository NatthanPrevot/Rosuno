// Authenticator setup for attorney and staff accounts (MVP-001 S2).
//
// Rendered on the server for every request. The trusted session, a fresh
// read of the request's own Auth account, its active User and its own
// Staff and Attorney Profiles decide whether this is an attorney or staff
// principal, and a fresh read of the session's assurance decides which
// fixed state is shown: set up an authenticator app, confirm a code from the
// one already set up, or continue. The one query value read, to, only says
// which of the principal's own workspaces to return to; the server checks it
// against the principal's own kinds and returns only to a fixed address. The
// page reads no route parameter, header, or cookie of its own, and shows no
// factor, key, or provider detail beyond what the setup form itself returns.
// DEV-001 pass 7 (hosted E2E D2 residual): or the one page inside the served
// workspace that to names, checked by the step-up rules (stepUpTargetOf);
// the setup's code form, the code confirmation link and Continue carry it.
// DEV-001 release 4: the setup in plain words (what an authenticator app is,
// then scan, or enter the key, then the code); the QR code the setup form
// shows is drawn from the server's strict reading of the provider's picture.
// DEV-001 release 4 (pass 15c): for a staff member, every state is drawn in
// the staff frame (StaffSecurityFrame); the forms and checks are unchanged.
//
// DEV-001 release 6 (pass 17c1; DEC-20261201-MFA-ACTIVATION): for an
// attorney, setting up two-step sign-in is no longer the application's gate
// right after starting but an account-preparation task: reached from the
// applicant's own pages it is drawn as that task (no application rail), and
// reached from any other attorney page it says why the page needs it
// (listing, consultations and the attorney workspace). Its words name no
// staff rule. The forms, checks and destinations are unchanged.
//
// DEV-001 release 6 (pass 18c; owner decision #40): after a staff-assisted
// lost-authenticator reset, an attorney's set-up says so ("Set up your new
// authenticator", with when it was reset), from the database's answer for
// the caller's own account (resetNoticeOf); without that answer the
// ordinary set-up is shown. The forms, checks and destinations are
// unchanged: the reset never lifts two-step sign-in.
//
// DEV-001 release 6 (pass 18g; owner decision #55,
// DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS): while the latest
// reset's replacement link is not redeemed, an attorney's page shows where
// the new authenticator is set up (the single-use link emailed to them, with
// its expiry) or, once the link has expired or was never sent, that a new
// recovery with Rosuno support is needed; no set-up form is offered here,
// because only an authenticator set up through the link counts. Without
// that answer the page is as before (the database decides again).

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { resetNoticeOf } from "../../../src/application/authenticator-reset-notice.ts";
import {
  readPendingReplacement,
  type PendingReplacement,
} from "../../../src/application/authenticator-replacement.ts";
import { resolveAccountSecurity } from "../../../src/application/totp-step-up.ts";
import { AUTHENTICATOR_RESET_NOTICE_SOURCE } from "../../../src/infrastructure/identity/authenticator-reset-notice-adapter.ts";
import {
  AUTHENTICATOR_SOURCES,
  REPLACEMENT_SOURCES,
} from "../../../src/infrastructure/identity/authenticator-provider.ts";
import { ApplicantFrame } from "../../../src/presentation/applicant-frame.tsx";
import {
  Alert,
  ButtonLink,
  Cluster,
  Eyebrow,
  Heading,
  Stack,
  Surface,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import { StaffSecurityFrame } from "../../../src/presentation/staff-security-frame.tsx";
import { EnrollmentForms } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Sign-in security",
  robots: { index: false, follow: false },
};

function SecurityFrame({
  title,
  staff = false,
  children,
}: {
  readonly title: string;
  // DEV-001 pass 15c: the page serves a staff member: the staff frame.
  readonly staff?: boolean;
  readonly children: ReactNode;
}) {
  if (staff) {
    return (
      <StaffSecurityFrame
        titleId="account-security-title"
        title={title}
        subtitle="Admin · Sign-in security"
      >
        <Stack>{children}</Stack>
      </StaffSecurityFrame>
    );
  }
  // DEV-001 release 4: the account card on the design's paper page, as the
  // sign-in card is drawn.
  return (
    <div className="rz rz-acard">
      <div className="wrap rz-acard__wrap">
        <Surface emphasis="raised" labelledBy="account-security-title">
          <Stack>
            <Eyebrow>Sign-in security</Eyebrow>
            <Heading as="h1" size="lg" id="account-security-title">
              {title}
            </Heading>
            {children}
          </Stack>
        </Surface>
      </div>
    </div>
  );
}

// DEV-001 release 4: the attorney application's pages. DEV-001 release 6
// (pass 17c1): reached from one of them, the setup is drawn as the
// applicant's account-preparation task and returns there.
const APPLICATION_TARGETS: readonly string[] = Object.freeze([
  "/attorney/apply",
  "/attorney/professional",
  "/attorney/application",
]);

// DEV-001 release 6 (pass 18c): the set-up after a staff-assisted reset.
const RESET_TITLE = "Set up your new authenticator";

function ResetNotice({ at }: { readonly at: string }) {
  return (
    <Alert
      tone="information"
      title="Your authenticator was reset"
      role="status"
    >
      {"At your request, Rosuno support reset your authenticator on "}
      <LocalTime at={at} style="day-time" />
      {
        ". Your previous authenticator no longer works and you were signed out everywhere. Set up a new one below to continue; two-step sign-in stays on for your account."
      }
    </Alert>
  );
}

// DEV-001 release 6 (pass 18g): the replacement link's state.
function ReplacementPending({
  pending,
}: {
  readonly pending: PendingReplacement;
}) {
  if (pending.linkState === "sent" && pending.linkExpiresAt !== null) {
    return (
      <>
        <Alert
          tone="information"
          title="Your authenticator was reset"
          role="status"
        >
          {"At your request, Rosuno support reset your authenticator on "}
          <LocalTime at={pending.resetAt} style="day-time" />
          {
            " and signed you out everywhere. We emailed you a single-use link to set up your new authenticator app. Open it while signed in; it expires "
          }
          <LocalTime at={pending.linkExpiresAt} style="day-time" />
          {"."}
        </Alert>
        <Text tone="muted">
          Only an authenticator app set up through that link works for two-step
          sign-in. Can&apos;t find the email? Check your spam folder, or contact
          Rosuno support.
        </Text>
      </>
    );
  }
  return (
    <Alert
      tone="warning"
      title="Your replacement link is no longer valid"
      role="status"
    >
      {"Rosuno support reset your authenticator on "}
      <LocalTime at={pending.resetAt} style="day-time" />
      {
        ", but the link to set up a new one has expired or could not be sent. Contact Rosuno support: they will verify your identity again and send you a new link. Two-step sign-in stays on for your account."
      }
    </Alert>
  );
}

// The setup's own words: what it is and why, and what an authenticator app
// is, with examples as a hint only. DEV-001 release 6: for an attorney, why
// it is needed (activation and privileged work), never a staff rule.
function SetUpIntroduction({ attorney }: { readonly attorney: boolean }) {
  return (
    <>
      <Text tone="muted">
        {attorney
          ? "Two-step sign-in confirms each sign-in with a 6-digit code from an authenticator app. It's needed before your profile can be listed and before you can take consultations or use the attorney workspace, and it takes about two minutes."
          : "Staff accounts confirm each sign-in with a 6-digit code from an authenticator app. It keeps your account safe even if someone learns your password, and it takes about two minutes to set up."}
      </Text>
      <div className="rz-mfa__what">
        <p className="sm l-fw600">What&apos;s an authenticator app?</p>
        <p className="sm muted">
          A free app on your phone that shows a new 6-digit code every 30
          seconds, for example Google Authenticator, Microsoft Authenticator or
          1Password.
        </p>
      </div>
    </>
  );
}

export default async function AccountSecurityPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly to?: string | string[] }>;
}) {
  // Assurance belongs to each request on the server; never prerender or
  // cache it.
  await connection();
  const { to } = await searchParams;
  const view = await resolveAccountSecurity(AUTHENTICATOR_SOURCES, to);
  // DEV-001 release 6 (pass 18g; owner decision #55): while the latest
  // reset's replacement link is not redeemed (null: none; undefined:
  // unreadable, then the page is as before).
  if (
    (view.status === "set-up" ||
      view.status === "step-up-required" ||
      view.status === "protected") &&
    view.kind === "attorney"
  ) {
    const pending = await readPendingReplacement(REPLACEMENT_SOURCES.port);
    if (pending !== null && pending !== undefined) {
      return (
        <SecurityFrame title={RESET_TITLE}>
          <ReplacementPending pending={pending} />
        </SecurityFrame>
      );
    }
  }
  if (view.status === "set-up") {
    // DEV-001 release 6 (pass 18c): whether staff reset this attorney's
    // authenticator (null for anyone else, or when it cannot be read).
    const resetAt =
      view.kind === "attorney"
        ? await resetNoticeOf(AUTHENTICATOR_RESET_NOTICE_SOURCE)
        : null;
    // DEV-001 release 6 (pass 17c1): from the applicant's own pages, the
    // account-preparation task; it returns to the page that asked.
    if (view.kind === "attorney" && APPLICATION_TARGETS.includes(view.target)) {
      return (
        <ApplicantFrame
          title={resetAt === null ? "Set up two-step sign-in" : RESET_TITLE}
          titleId="account-security-title"
          area={null}
          kicker="Account preparation"
        >
          {resetAt === null ? null : <ResetNotice at={resetAt} />}
          <SetUpIntroduction attorney />
          <EnrollmentForms kind={view.kind} to={view.target} />
        </ApplicantFrame>
      );
    }
    return (
      <SecurityFrame
        title={
          view.kind === "attorney"
            ? resetAt === null
              ? "Set up two-step sign-in"
              : RESET_TITLE
            : "Secure your account"
        }
        staff={view.kind === "staff"}
      >
        {resetAt === null ? null : <ResetNotice at={resetAt} />}
        <SetUpIntroduction attorney={view.kind === "attorney"} />
        <EnrollmentForms kind={view.kind} to={view.target} />
      </SecurityFrame>
    );
  }
  if (view.status === "step-up-required") {
    return (
      <SecurityFrame
        title="Authenticator app set up"
        staff={view.kind === "staff"}
      >
        <Text tone="muted">
          An authenticator app is set up for this account. Confirm a code from
          it to continue.
        </Text>
        <Cluster>
          <ButtonLink variant="primary" href={view.stepUp}>
            Confirm a code
          </ButtonLink>
        </Cluster>
      </SecurityFrame>
    );
  }
  if (view.status === "protected") {
    return (
      <SecurityFrame title="Sign-in confirmed" staff={view.kind === "staff"}>
        <Alert tone="success" title="Authenticator app set up" role="status">
          This session is confirmed with a code from your authenticator app.
        </Alert>
        <Cluster>
          <ButtonLink variant="primary" href={view.destination}>
            Continue
          </ButtonLink>
        </Cluster>
      </SecurityFrame>
    );
  }
  if (view.status === "sign-in-required") {
    // DEV-001 release 6 staging fixes (D4): also a session that has ended
    // (for example everywhere, by a staff-assisted authenticator reset);
    // signing in again returns here, where the recovery step is shown.
    return (
      <SecurityFrame title="Sign in to continue">
        <Text tone="muted">
          You are signed out, or your session has ended. Sign in again with your
          attorney or staff account to continue.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href="/sign-in?continuation=%2Faccount%2Fsecurity"
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </SecurityFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <SecurityFrame title="Sign-in security not available">
        <Alert tone="warning" title="Not available" role="status">
          This is available only to attorney and staff accounts. Any other
          access the account has is unchanged.
        </Alert>
        {/* DEV-001 release 6 pass 18f (RECONCILE T5): no home-return link;
            the header's own navigation leaves this page. */}
      </SecurityFrame>
    );
  }
  return (
    <SecurityFrame title="Sign-in security unavailable">
      <Alert tone="error" title="Could not be opened" role="alert">
        Sign-in security could not be opened right now. Please try again later.
      </Alert>
    </SecurityFrame>
  );
}
