// The client's notification center (MVP-001 S10; MBS section 15 deliverable
// 12C "user-facing notification/status surfaces"; MB section 98).
//
// Rendered on the server for every request and never indexed. The verified
// client of the request decides access (the client intake sources); the
// database answers only the client's own in-app Notifications, newest first,
// each with its link (the client's own Request or Consultation page, or,
// MVP-001 S11 correction D14, the client's own reported problems page) and
// the delivery state of its email twin. Nothing about an address or a provider is
// shown. An acknowledgement-required Notification offers the acknowledge
// form; the database decides again on submission. DEV-001: the owner's UI/UX
// design places the notification center in the client account's Settings,
// Notifications, with the table's existing markup; the design's notification
// preferences have no record yet and show its "Not available yet" state.
// DEV-001 pass 8: once shown, the Notifications listed are marked read for
// the bell's count (MarkShownRead; the database marks only the client's own).
// DEV-001 release 6 staging fixes (P4; the owner's decision on notification
// preferences): the design's preferences, Essential (always on) and
// Optional, the Reminders switch (the consultation reminder email, read and
// recorded through the client's own preference read and command; on unless
// turned off).

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  resolveClientNotifications,
  type CenterEntry,
} from "../../../src/application/notification-center.ts";
import { resolveClientConsultationParties } from "../../../src/application/consultation-outcomes.ts";
import { resolveNotificationPreferences } from "../../../src/application/preferences.ts";
import { getShellView } from "../../../src/application/shell.ts";
import { CLIENT_CENTER_SOURCES } from "../../../src/infrastructure/communications/communication-adapter.ts";
import { CLIENT_OUTCOME_SOURCES } from "../../../src/infrastructure/consultations/completion-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../src/infrastructure/identity/server-session-source.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import { PREFERENCE_SOURCES } from "../../../src/infrastructure/workspaces/preference-adapter.ts";
import {
  ClientAccount,
  ClientGate,
  ClientSettings,
  NotAvailableYet,
} from "../../../src/presentation/client-account.tsx";
import {
  CENTER_INTRO,
  CENTER_TITLE,
  consultationOfLink,
  EMAIL_STATE_LABELS,
  NO_NOTIFICATIONS,
  notificationLabelFor,
  OPEN_NOTIFICATION_LABEL,
} from "../../../src/presentation/communication-labels.ts";
import {
  Alert,
  AppLink,
  ButtonLink,
  Stack,
  Status,
  Table,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { firstNameOf } from "../../../src/presentation/consultation-labels.ts";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import { PreferenceSwitch } from "../../../src/presentation/preference-forms.tsx";
import { SitePage } from "../../../src/presentation/site-chrome.tsx";
import { signOut } from "../../sign-in/actions.ts";
import { setRemindersAction } from "./actions.ts";
import { AcknowledgeForm, MarkShownRead } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Notifications",
  robots: { index: false, follow: false },
};

function CenterTable({
  entries,
  prefix,
  attorneys,
}: {
  readonly entries: readonly CenterEntry[];
  readonly prefix: string;
  // DEV-001 release 6 staging fixes (P2): the attorney's first name by
  // Consultation id, for the joining notice.
  readonly attorneys: ReadonlyMap<string, string>;
}) {
  if (entries.length === 0) {
    return <Text tone="muted">{NO_NOTIFICATIONS}</Text>;
  }
  return (
    <Table id={`${prefix}-notifications`} caption="Your notifications">
      <thead>
        <tr>
          <th scope="col">Notification</th>
          {/* DEV-001 pass 10 (PASS3 T0-3): each time in the viewer's zone,
              named with it. */}
          <th scope="col">Received</th>
          <th scope="col">Email</th>
          <th scope="col">Actions</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <tr key={entry.id}>
            <td>
              {entry.critical ? (
                <Status tone="warning">Important</Status>
              ) : null}{" "}
              {notificationLabelFor(
                entry.type,
                "client",
                attorneys.get(consultationOfLink(entry.linkPath) ?? "") ?? null,
              )}
            </td>
            <td>
              <LocalTime at={entry.createdAt} style="datetime" />
            </td>
            <td>
              {entry.emailState === null
                ? "No email"
                : EMAIL_STATE_LABELS[entry.emailState]}
            </td>
            <td>
              <Stack gap="tight">
                {entry.linkPath === null ? null : (
                  <ButtonLink variant="tertiary" href={entry.linkPath}>
                    {OPEN_NOTIFICATION_LABEL}
                  </ButtonLink>
                )}
                {entry.acknowledgementRequired &&
                entry.state !== "acknowledged" ? (
                  <AcknowledgeForm notificationId={entry.id} />
                ) : null}
                {entry.state === "acknowledged" ? (
                  <Text size="small">Acknowledged</Text>
                ) : null}
              </Stack>
            </td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export default async function ClientNotificationsPage() {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const view = await resolveClientNotifications(CLIENT_CENTER_SOURCES);
  if (view.status === "sign-in-required") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Sign in to continue">
          <p className="sm muted">
            Notifications are available only to signed-in client accounts.
          </p>
          <AppLink
            className="btn btn-ink"
            href="/sign-in?continuation=%2Fclient%2Fnotifications"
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
        <ClientGate heading="Notifications not available">
          <Alert tone="warning" title="Not available" role="status">
            This account does not have access to client notifications.
          </Alert>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "notification.view_unavailable", {
      route: "/client/notifications",
      outcome: view.status,
    });
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Notifications unavailable">
          <Alert tone="error" title="Something went wrong" role="alert">
            Your notifications could not be shown right now. Please try again
            later.
          </Alert>
          <AppLink className="cx-link" href="/client">
            Back to your account
          </AppLink>
        </ClientGate>
      </SitePage>
    );
  }
  const preferences = await resolveNotificationPreferences(PREFERENCE_SOURCES);
  // DEV-001 release 6 staging fixes (P2, spec section 5): a joining notice
  // names its attorney ("{attorney} accepted — join now."); the client's
  // parties read is asked only when one is listed.
  const parties = view.entries.some(
    (entry) => entry.type === "consultation_joinable",
  )
    ? await resolveClientConsultationParties(CLIENT_OUTCOME_SOURCES)
    : null;
  const attorneys = new Map<string, string>();
  if (parties !== null && parties.status === "ready") {
    for (const [id, party] of parties.parties) {
      const first = firstNameOf(party.attorneyName);
      if (first !== null) {
        attorneys.set(id, first);
      }
    }
  }
  return (
    <SitePage session={shell.session} signOut={signOut}>
      <ClientAccount area="settings" heading="Settings">
        <ClientSettings category="notifications" labelledBy="cx-set-h">
          <div className="rz-cx-panel">
            <h2 className="cx-ct2" id="cx-set-h">
              {CENTER_TITLE}
            </h2>
            <Text tone="muted">{CENTER_INTRO}</Text>
            <CenterTable
              entries={view.entries}
              prefix="client"
              attorneys={attorneys}
            />
            <MarkShownRead
              notificationIds={view.entries.map((entry) => entry.id)}
            />
          </div>
          <p className="cx-sgrp">Essential</p>
          <div className="cx-srow">
            <div>
              <p className="cx-st">Request and consultation updates</p>
              <p className="cx-sd">
                Responses, confirmations, payments, changes and cancellations.
                Always sent.
              </p>
            </div>
            <span className="cx-lock">Always on</span>
          </div>
          <p className="cx-sgrp">Optional</p>
          {preferences.status === "ready" ? (
            <PreferenceSwitch
              action={setRemindersAction}
              enabled={preferences.reminders}
              title="Reminders"
              description="An email before each scheduled consultation."
              rowClass="cx-srow"
              titleClass="cx-st"
              descriptionClass="cx-sd"
            />
          ) : (
            <NotAvailableYet reason="your notification preferences could not be shown right now." />
          )}
        </ClientSettings>
      </ClientAccount>
    </SitePage>
  );
}
