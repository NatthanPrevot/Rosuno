// The signed-in account (DEV-001).
//
// Rendered on the server for every request and never indexed. The
// centralized account standing (src/application/workspace-routing.ts) reads,
// through the request's own session, the account's own email address, its
// display name and account state, the workspaces it holds and its attorney
// application's standing, and the page shows them read-only: who is signed
// in, as which roles, where each workspace is, where sign-in security is
// managed, and sign-out (the existing server action). The attorney settings
// and the staff frame link here. It changes nothing, reads no route
// parameter, query, header or cookie of its own, and every linked page
// decides its own access. A role or stage shown here is a record stage only.
// DEV-001 release 4 (pass 15c): the neutral page where sign-in lands when the
// standing cannot be read, the account holds no Rosuno User or the account
// is not active; its unavailable state offers to try again.

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  ACCOUNT_STATE_WORDS,
  ATTORNEY_STANDING_LABELS,
  resolveAccountStanding,
  signInPathTo,
  workspacesOf,
} from "../../src/application/workspace-routing.ts";
import { ACCOUNT_STANDING_WITH_REQUESTS } from "../../src/infrastructure/identity/account-standing-source.ts";
import {
  Alert,
  Button,
  ButtonLink,
  Cluster,
  Eyebrow,
  Heading,
  Page,
  Stack,
  Surface,
  Table,
  Text,
} from "../../src/presentation/design-system.tsx";
import { signOut } from "../sign-in/actions.ts";

export const metadata: Metadata = {
  title: "Your account",
  robots: { index: false, follow: false },
};

function AccountFrame({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <Page density="public">
      <Surface emphasis="raised" labelledBy="account-title">
        <Stack>
          <Eyebrow>Your account</Eyebrow>
          <Heading as="h1" size="lg" id="account-title">
            {title}
          </Heading>
          {children}
        </Stack>
      </Surface>
    </Page>
  );
}

export default async function AccountPage() {
  // The account belongs to each request on the server; never prerender or
  // cache it.
  await connection();
  const standing = await resolveAccountStanding(ACCOUNT_STANDING_WITH_REQUESTS);
  if (standing.status === "sign-in-required") {
    return (
      <AccountFrame title="Sign in to continue">
        <Text tone="muted">
          Your account details are available only to the signed-in account.
        </Text>
        <Cluster>
          <ButtonLink variant="primary" href={signInPathTo("/account")}>
            Sign in
          </ButtonLink>
        </Cluster>
      </AccountFrame>
    );
  }
  // DEV-001 pass 15c: sign-in lands here when the account's standing cannot
  // be read (never on a workspace), so the page offers to try again.
  if (standing.status !== "ready") {
    return (
      <AccountFrame title="We couldn’t open your workspace">
        <Alert tone="error" title="Could not be shown" role="alert">
          Your account details could not be shown right now. This is usually
          temporary: try again in a moment.
        </Alert>
        <Cluster>
          <ButtonLink variant="primary" href="/workspace">
            Try again
          </ButtonLink>
          <ButtonLink variant="tertiary" href="/">
            Return to the home page
          </ButtonLink>
        </Cluster>
      </AccountFrame>
    );
  }
  const workspaces = workspacesOf(standing);
  const professional = standing.staff || standing.attorney !== null;
  return (
    <AccountFrame title={standing.displayName ?? standing.email}>
      <Text tone="muted">
        You are signed in with this account. Only you can see these details.
      </Text>
      <Table id="account-details" caption="Account details">
        <thead>
          <tr>
            <th scope="col">Item</th>
            <th scope="col">Details</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Name</th>
            <td>{standing.displayName ?? "Not provided"}</td>
          </tr>
          <tr>
            <th scope="row">Email address</th>
            <td>{standing.email}</td>
          </tr>
          <tr>
            <th scope="row">Account state</th>
            <td>
              {standing.accountState === null
                ? "Setup not finished"
                : ACCOUNT_STATE_WORDS[standing.accountState]}
            </td>
          </tr>
          <tr>
            <th scope="row">Client account</th>
            <td>{standing.client ? "Yes" : "No"}</td>
          </tr>
          <tr>
            <th scope="row">Attorney application</th>
            <td>
              {standing.attorney === null
                ? standing.registrationPath === "attorney"
                  ? "Not started yet"
                  : "None"
                : ATTORNEY_STANDING_LABELS[standing.attorney]}
            </td>
          </tr>
          {standing.staff ? (
            <tr>
              <th scope="row">Staff</th>
              <td>Staff member</td>
            </tr>
          ) : null}
        </tbody>
      </Table>
      {standing.attorney === "more-information" ? (
        <Alert
          tone="warning"
          title="Review staff asked for more information"
          role="status"
        >
          Your attorney application is back with you. See what was asked on your
          application status page.
        </Alert>
      ) : null}
      {standing.accountState === "pending_verification" ? (
        <Alert tone="warning" title="Finish your account setup" role="status">
          Your email address is confirmed, but your account setup did not
          finish. Use Finish setup to complete it.
        </Alert>
      ) : null}
      <Cluster>
        {workspaces.map((workspace, index) => (
          <ButtonLink
            key={workspace.href}
            variant={index === 0 ? "primary" : "secondary"}
            href={workspace.href}
          >
            {workspace.label}
          </ButtonLink>
        ))}
        {standing.accountState === "pending_verification" ? (
          <ButtonLink variant="primary" href="/auth/confirm">
            Finish setup
          </ButtonLink>
        ) : null}
        <ButtonLink
          variant="tertiary"
          href={
            professional ? "/account/security" : "/client/settings/security"
          }
        >
          Sign-in and security
        </ButtonLink>
      </Cluster>
      <form action={signOut}>
        <Cluster>
          <Button variant="secondary" type="submit">
            Sign out
          </Button>
        </Cluster>
      </form>
    </AccountFrame>
  );
}
