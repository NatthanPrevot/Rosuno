// Session step-up for attorney and staff accounts (MVP-001 S2).
//
// Rendered on the server for every request. The trusted session, a fresh
// read of the request's own Auth account, its active User and its own
// Staff and Attorney Profiles decide whether this is an attorney or staff
// principal, and a fresh read of the session's assurance decides which
// fixed state is shown: confirm a code from the authenticator app, set one
// up first, or continue because this session is already confirmed. The one
// query value read, to, only says which of the principal's own workspaces to
// return to; the server checks it against the principal's own kinds and
// returns only to a fixed address. The page reads no route parameter,
// header, or cookie of its own.
//
// DEV-001 release 4 (pass 15c; the owner's directive: administrators never
// appear as clients while signing in): when the page serves a staff member
// (the principal kind the use case decided), each state is drawn in the
// staff frame with staff wording (StaffSecurityFrame); the account strip
// above lists no client workspace for a staff member. The states, the form,
// the destinations and every check are unchanged.

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { ACCOUNT_PAGES } from "../../../src/application/session-assurance.ts";
import { resolveStepUp } from "../../../src/application/totp-step-up.ts";
import { AUTHENTICATOR_SOURCES } from "../../../src/infrastructure/identity/authenticator-provider.ts";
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
import { StaffSecurityFrame } from "../../../src/presentation/staff-security-frame.tsx";
import { StepUpForm } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Confirm your sign-in",
  robots: { index: false, follow: false },
};

function StepUpFrame({
  title,
  staff = false,
  children,
}: {
  readonly title: string;
  // DEV-001 pass 15c: the page serves a staff member.
  readonly staff?: boolean;
  readonly children: ReactNode;
}) {
  if (staff) {
    return (
      <StaffSecurityFrame
        titleId="step-up-title"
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
        <Surface emphasis="raised" labelledBy="step-up-title">
          <Stack>
            <Eyebrow>Sign-in security</Eyebrow>
            <Heading as="h1" size="lg" id="step-up-title">
              {title}
            </Heading>
            {children}
          </Stack>
        </Surface>
      </div>
    </div>
  );
}

export default async function StepUpPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly to?: string | string[] }>;
}) {
  // Assurance belongs to each request on the server; never prerender or
  // cache it.
  await connection();
  const { to } = await searchParams;
  const view = await resolveStepUp(AUTHENTICATOR_SOURCES, to);
  if (view.status === "ready") {
    const staff = view.kind === "staff";
    return (
      <StepUpFrame
        title={staff ? "Confirm your staff sign-in" : "Confirm your sign-in"}
        staff={staff}
      >
        <Text tone="muted">
          {staff
            ? "Open your authenticator app and enter the 6-digit code it shows for Rosuno. Staff accounts confirm each sign-in this way before the administration workspace opens."
            : "Open your authenticator app and enter the 6-digit code it shows for Rosuno. Attorney and staff accounts confirm each sign-in this way."}
        </Text>
        <StepUpForm to={view.target} />
      </StepUpFrame>
    );
  }
  if (view.status === "set-up-required") {
    const staff = view.kind === "staff";
    return (
      <StepUpFrame title="Set up an authenticator app first" staff={staff}>
        <Text tone="muted">
          {staff
            ? "Staff accounts confirm each sign-in with a 6-digit code from an authenticator app. None is set up for this account yet; it takes about two minutes."
            : "Attorney and staff accounts confirm each sign-in with a 6-digit code from an authenticator app. None is set up for this account yet; it takes about two minutes."}
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href={ACCOUNT_PAGES[view.kind].security}
          >
            Set up an authenticator app
          </ButtonLink>
        </Cluster>
      </StepUpFrame>
    );
  }
  if (view.status === "stepped-up") {
    return (
      <StepUpFrame title="Sign-in confirmed" staff={view.kind === "staff"}>
        <Alert tone="success" title="Already confirmed" role="status">
          This session is already confirmed with a code from your authenticator
          app.
        </Alert>
        <Cluster>
          <ButtonLink variant="primary" href={view.destination}>
            Continue
          </ButtonLink>
        </Cluster>
      </StepUpFrame>
    );
  }
  if (view.status === "sign-in-required") {
    return (
      <StepUpFrame title="Sign in to continue">
        <Text tone="muted">
          Confirming a sign-in is available only to a signed-in attorney or
          staff account.
        </Text>
        <Cluster>
          <ButtonLink variant="primary" href="/sign-in">
            Sign in
          </ButtonLink>
        </Cluster>
      </StepUpFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <StepUpFrame title="Not available">
        <Alert tone="warning" title="Not available" role="status">
          This is available only to attorney and staff accounts. Any other
          access the account has is unchanged.
        </Alert>
        <Cluster>
          <ButtonLink variant="tertiary" href="/">
            Return to the home page
          </ButtonLink>
        </Cluster>
      </StepUpFrame>
    );
  }
  return (
    <StepUpFrame title="Sign-in confirmation unavailable">
      <Alert tone="error" title="Could not be confirmed" role="alert">
        Whether this session is confirmed could not be checked right now. Please
        try again later.
      </Alert>
    </StepUpFrame>
  );
}
