// The client's account security (DEV-001: the owner's UI/UX design, the
// client account's Settings, Account security; MBS section 18.2 "profile /
// settings").
//
// Rendered on the server for every request and never indexed. The verified
// client of the request decides access (the client intake sources, through
// the existing account overview read); nothing else is read and nothing here
// changes anything. A client account signs in with its email address and
// password: the page says where the existing password reset starts. DEV-001
// pass 10: with the signed-in email address (the account standing read), the
// design's "Send reset link" asks the existing password recovery request
// for it (the forgot-password page's own action; nothing else is offered). Two-step
// sign-in (the authenticator setup page serves attorney and staff accounts
// only), the signed-in devices and the account activity of the design have
// no record for a client yet, so each shows the design's "Not available yet"
// state.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolveClientAccount } from "../../../../src/application/participant-workspaces.ts";
import { getShellView } from "../../../../src/application/shell.ts";
import { resolveAccountStanding } from "../../../../src/application/workspace-routing.ts";
import { ACCOUNT_STANDING_SOURCES } from "../../../../src/infrastructure/identity/account-standing-source.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../../src/infrastructure/identity/server-session-source.ts";
import { logRequestEvent } from "../../../../src/infrastructure/observability/request-log.ts";
import { CLIENT_WORKSPACE_SOURCES } from "../../../../src/infrastructure/workspaces/workspace-adapter.ts";
import {
  ClientAccount,
  ClientGate,
  ClientSettings,
  NotAvailableYet,
} from "../../../../src/presentation/client-account.tsx";
import { Alert, AppLink } from "../../../../src/presentation/design-system.tsx";
import { SitePage } from "../../../../src/presentation/site-chrome.tsx";
import { SIGN_IN_SECURITY_NOTE } from "../../../../src/presentation/workspace-labels.ts";
import { signOut } from "../../../sign-in/actions.ts";
import { SendResetLink } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Account security",
  robots: { index: false, follow: false },
};

export default async function ClientSecurityPage() {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const view = await resolveClientAccount(CLIENT_WORKSPACE_SOURCES);
  if (view.status === "sign-in-required") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Sign in to continue">
          <p className="sm muted">
            Your settings are available only to their signed-in client.
          </p>
          <AppLink
            className="btn btn-ink"
            href="/sign-in?continuation=%2Fclient%2Fsettings%2Fsecurity"
          >
            Sign in
          </AppLink>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status === "denied") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Settings unavailable">
          <Alert tone="warning" title="Not available" role="status">
            This account does not have client settings.
          </Alert>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "client_settings.unavailable", {
      route: "/client/settings/security",
      outcome: view.status,
    });
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Settings unavailable">
          <Alert tone="error" title="Something went wrong" role="alert">
            Your settings could not be shown right now. Please try again later.
          </Alert>
        </ClientGate>
      </SitePage>
    );
  }
  // DEV-001 pass 10: the signed-in email address, from the centralized
  // account standing (the same request's own session), as My profile reads
  // it.
  const standing = await resolveAccountStanding(ACCOUNT_STANDING_SOURCES);
  return (
    <SitePage session={shell.session} signOut={signOut}>
      <ClientAccount area="settings" heading="Settings">
        <ClientSettings category="security" labelledBy="cx-set-h">
          <h2 className="cx-ct2" id="cx-set-h">
            Account security
          </h2>
          <div className="cx-rows l-mt8">
            {/* DEV-001 pass 10: the design's "Send reset link", through the
                existing password recovery request for the signed-in email
                address (the forgot-password page's own action and neutral
                messages); without that address, the note as before. */}
            {standing.status === "ready" ? (
              <div className="cx-srow">
                <div>
                  <p className="cx-st">Password</p>
                  <p className="cx-sd">{`Change it with a secure link sent to ${standing.email}.`}</p>
                </div>
                <SendResetLink email={standing.email} />
              </div>
            ) : (
              <div className="cx-srow">
                <div>
                  <p className="cx-st">Password</p>
                  <p className="cx-sd">{SIGN_IN_SECURITY_NOTE}</p>
                </div>
              </div>
            )}
            <div className="cx-srow">
              <div>
                <p className="cx-st">Two-step sign-in</p>
                <p className="cx-sd">
                  Not available yet — two-step sign-in is offered to attorney
                  and staff accounts.
                </p>
              </div>
              <span className="tag">Not available</span>
            </div>
          </div>
          <p className="cx-sgrp">Signed-in devices</p>
          <NotAvailableYet
            reason="your account does not list its signed-in devices yet. Use Sign out at the top of the page to sign out of this browser."
            placeholder="[session length and sign-out rules — per security policy]"
          />
          <p className="cx-sgrp">Recent account activity</p>
          <NotAvailableYet reason="your account does not list its sign-in activity yet." />
        </ClientSettings>
      </ClientAccount>
    </SitePage>
  );
}
