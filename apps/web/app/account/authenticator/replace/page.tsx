// The attorney's replacement authenticator link (DEV-001 release 6, pass
// 18g; owner decision #55, DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS).
//
// Rendered on the server for every request. After a staff-assisted reset,
// Rosuno emails the attorney a single-use link to this page (72 hours). The
// trusted session decides that the caller is an attorney; the one query
// value read, token, is the link's token, which the database checks for the
// caller's own account only (another account's link is not found). A ready
// link offers the authenticator setup: starting removes any authenticator
// set up outside the link, the first code verifies the session with the new
// one, and the link is then redeemed once, so only that authenticator counts
// for two-step sign-in. An expired, used or replaced link says what to do;
// nothing here turns two-step sign-in off. The token is never logged or
// stored by the website; it goes back only in the page's own forms.

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { resolveReplacementLink } from "../../../../src/application/authenticator-replacement.ts";
import { REPLACEMENT_SOURCES } from "../../../../src/infrastructure/identity/authenticator-provider.ts";
import {
  Alert,
  ButtonLink,
  Cluster,
  Eyebrow,
  Heading,
  Stack,
  Surface,
  Text,
} from "../../../../src/presentation/design-system.tsx";
import { ReplacementForms } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Set up your new authenticator",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

function Frame({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="rz rz-acard">
      <div className="wrap rz-acard__wrap">
        <Surface emphasis="raised" labelledBy="replacement-title">
          <Stack>
            <Eyebrow>Sign-in security</Eyebrow>
            <Heading as="h1" size="lg" id="replacement-title">
              {title}
            </Heading>
            {children}
          </Stack>
        </Surface>
      </div>
    </div>
  );
}

const SUPPORT =
  "Contact Rosuno support: they will verify your identity again and send you a new link. Two-step sign-in stays on for your account.";

export default async function ReplacementPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly token?: string | string[] }>;
}) {
  // The link's state belongs to each request; never prerender or cache it.
  await connection();
  const { token } = await searchParams;
  const view = await resolveReplacementLink(REPLACEMENT_SOURCES, token);
  switch (view.status) {
    case "ready":
      return (
        <Frame title="Set up your new authenticator">
          <Text tone="muted">
            Rosuno support reset your authenticator at your request. Set up your
            authenticator app again here: only an app set up through this link
            works for two-step sign-in, and the link works once.
          </Text>
          <ReplacementForms token={typeof token === "string" ? token : ""} />
        </Frame>
      );
    case "used":
      return (
        <Frame title="Link already used">
          <Alert tone="success" title="New authenticator set up" role="status">
            This link was already used to set up your new authenticator.
          </Alert>
          <Cluster>
            <ButtonLink variant="primary" href="/attorney/dashboard">
              Continue
            </ButtonLink>
          </Cluster>
        </Frame>
      );
    case "expired":
      return (
        <Frame title="Link expired">
          <Alert tone="warning" title="This link has expired" role="status">
            {`A replacement link is valid for 72 hours. ${SUPPORT}`}
          </Alert>
        </Frame>
      );
    case "superseded":
      return (
        <Frame title="Link replaced">
          <Alert
            tone="warning"
            title="A newer reset replaced this link"
            role="status"
          >
            {`Use the link in the newest email from Rosuno, or contact Rosuno support. ${SUPPORT}`}
          </Alert>
        </Frame>
      );
    case "not_found":
      return (
        <Frame title="Link not valid">
          <Alert
            tone="warning"
            title="This link is not valid here"
            role="status"
          >
            Make sure you are signed in to the account the email was sent to,
            and that you opened the whole link from the newest email.
          </Alert>
        </Frame>
      );
    case "sign-in-required":
      return (
        <Frame title="Sign in to continue">
          <Text tone="muted">
            Sign in to your attorney account, then open the link from your email
            again.
          </Text>
          <Cluster>
            <ButtonLink variant="primary" href="/sign-in">
              Sign in
            </ButtonLink>
          </Cluster>
        </Frame>
      );
    case "denied":
    case "not-attorney":
      return (
        <Frame title="Not available">
          <Alert tone="warning" title="Not available" role="status">
            This link is only for the attorney account it was sent to.
          </Alert>
        </Frame>
      );
    default:
      return (
        <Frame title="Could not be opened">
          <Alert tone="error" title="Could not be opened" role="alert">
            The link could not be checked right now. Please try again later.
          </Alert>
        </Frame>
      );
  }
}
