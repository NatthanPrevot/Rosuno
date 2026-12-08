// The attorney's notification center (MVP-001 S10; MBS section 15
// deliverable 12C "user-facing notification/status surfaces"; MB section 98).
//
// Rendered on the server for every request and never indexed. The step-up
// gate comes first (MVP-001 S2); then the trusted session and the trusted
// attorney principal source decide access through the unchanged Security
// Shell. The database answers only the attorney's own in-app Notifications
// (at aal2), newest first, each with its link (the attorney's own Request or
// Consultation page, or, MVP-001 S11 correction D14, the attorney's own
// reported problems page) and the delivery state of its email twin. Nothing about
// an address, a provider or the client's identity is shown. An
// acknowledgement-required Notification offers the acknowledge form; the
// database decides again on submission.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, the attorney
// workspace Settings & help, Notifications): the workspace frame around the
// design's Settings categories and panel, the notification center as the
// design's rows (with the existing acknowledgement form), and preferences in
// the design's "Not available yet" state with the policy placeholder. A
// visitor the page does not admit sees the design's signed-out panel.
//
// DEV-001 pass 3 (A-TN-3): and the Talk Now readiness checks.
// DEV-001 release 6 staging fixes (P4; the owner's decision on notification
// preferences): the Preferences show the design's Email switch, "New
// requests and consultation reminders" (completion, addendum 6: the email of
// new requests and of consultation reminders, read and recorded through the
// attorney's own preference read and command, behind the step-up gate; on
// unless turned off); the in-app notifications and every essential
// notification are always sent.
// DEV-001 pass 8: once shown, the Notifications listed are marked read for
// the bell's count (MarkShownRead, behind the step-up gate; the database
// marks only the attorney's own).
// DEV-001 hosted E2E r116 R3: the suspension email links here, so a
// suspended attorney the workspace refuses reads their own Notifications in
// the signed-out frame, read only (no acknowledgement, no marking read, no
// workspace navigation), with a link only to the application status page,
// the one linked page a suspended profile can open.

import type { Metadata } from "next";

import { resolveListingReadiness } from "../../../src/application/attorney-professional.ts";
import { resolveAttorneySchedule } from "../../../src/application/attorney-schedule.ts";
import {
  listedAnywhere,
  listingGapsOf,
} from "../../../src/application/listing-readiness.ts";
import { resolveAttorneyOffers } from "../../../src/application/consultation-offers.ts";
import { OFFER_SOURCES } from "../../../src/infrastructure/offers/consultation-offer-adapter.ts";
import { ATTORNEY_PROFESSIONAL_SOURCES } from "../../../src/infrastructure/professional/attorney-professional-adapter.ts";
import { ATTORNEY_SCHEDULE_SOURCES } from "../../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";
import { resolveNotificationPreferences } from "../../../src/application/preferences.ts";
import { PREFERENCE_SOURCES } from "../../../src/infrastructure/workspaces/preference-adapter.ts";
import { PreferenceSwitch } from "../../../src/presentation/preference-forms.tsx";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  resolveAttorneyNotifications,
  resolveSuspendedAttorneyNotifications,
  type CenterEntry,
} from "../../../src/application/notification-center.ts";
import {
  ATTORNEY_CENTER_SOURCES,
  SUSPENDED_ATTORNEY_CENTER_SOURCES,
} from "../../../src/infrastructure/communications/communication-adapter.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import {
  AttorneyGate,
  AttorneyWorkspace,
  NotAvailableYet,
  Pill,
  SettingsPanel,
} from "../../../src/presentation/attorney-workspace.tsx";
import {
  CENTER_INTRO,
  CENTER_TITLE,
  EMAIL_STATE_LABELS,
  NO_NOTIFICATIONS,
  notificationLabelFor,
  OPEN_NOTIFICATION_LABEL,
} from "../../../src/presentation/communication-labels.ts";
import {
  Alert,
  AppLink,
  ButtonLink,
  Cluster,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { gapText } from "../../../src/presentation/listing-labels.ts";
import { requireSteppedUp } from "../../account/gate.ts";
import { setAttorneyEmailAction } from "./actions.ts";
import { AcknowledgeForm, MarkShownRead } from "./forms.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";

export const metadata: Metadata = {
  title: "Notifications",
  robots: { index: false, follow: false },
};

function GateFrame({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <AttorneyGate titleId="attorney-notifications-title" title={title}>
      {children}
    </AttorneyGate>
  );
}

const BACK = (
  <Cluster>
    <ButtonLink variant="tertiary" href="/attorney/dashboard">
      Back to Overview
    </ButtonLink>
  </Cluster>
);

// The application status page: the one linked page a suspended profile can
// open (R3).
const SUSPENDED_LINK = "/attorney/application";

// The notification center as the design's Settings rows: what happened and
// when on the left, what can be done on the right. Read only (R3): no
// acknowledgement, and a link only to the application status page.
function CenterRows({
  entries,
  readOnly = false,
}: {
  readonly entries: readonly CenterEntry[];
  readonly readOnly?: boolean;
}) {
  if (entries.length === 0) {
    return <Text tone="muted">{NO_NOTIFICATIONS}</Text>;
  }
  return (
    <ul className="aw-rows" aria-label="Your notifications">
      {entries.map((entry) => (
        <li className="set-row" key={entry.id}>
          <div>
            <p className="b">
              {entry.critical ? (
                <>
                  <Pill tone="warning">Important</Pill>{" "}
                </>
              ) : null}
              {notificationLabelFor(entry.type, "attorney")}
            </p>
            <p className="xs subtle">
              {"Received "}
              <LocalTime at={entry.createdAt} />
              {` · ${
                entry.emailState === null
                  ? "No email"
                  : EMAIL_STATE_LABELS[entry.emailState]
              }`}
            </p>
          </div>
          <div className="aw-row-acts">
            {entry.linkPath === null ||
            (readOnly && entry.linkPath !== SUSPENDED_LINK) ? null : (
              <AppLink className="link sm" href={entry.linkPath}>
                {OPEN_NOTIFICATION_LABEL}
              </AppLink>
            )}
            {!readOnly &&
            entry.acknowledgementRequired &&
            entry.state !== "acknowledged" ? (
              <AcknowledgeForm notificationId={entry.id} />
            ) : null}
            {entry.state === "acknowledged" ? (
              <Pill tone="success">Acknowledged</Pill>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

// DEV-001 pass 3 (A-TN-3, SET-4): whether Talk Now requests can reach the
// attorney, as the existing reads answer it (each use case decides access
// again; nothing here turns anything on): an approved profile, at least one
// consultation option, Instant mode configured for the attorney and on for
// this signed-in session. A check that cannot be read says so. DEV-001
// release 4: and the profile listed in at least one jurisdiction (the
// attorney's own listing readiness read).
async function TalkNowReadiness() {
  const [schedule, offers, readiness] = await Promise.all([
    resolveAttorneySchedule(ATTORNEY_SCHEDULE_SOURCES),
    resolveAttorneyOffers(OFFER_SOURCES),
    resolveListingReadiness(ATTORNEY_PROFESSIONAL_SOURCES),
  ]);
  const scheduleReady = schedule.status === "ready" ? schedule : null;
  const offersReady = offers.status === "ready" ? offers : null;
  // Hosted E2E r116 O-e: Talk Now is never "Ready" before approval; until
  // then both Talk Now checks say "Not yet" with the reason.
  const approved =
    scheduleReady === null ? null : scheduleReady.stage === "approved";
  const AFTER_APPROVAL = "Talk Now starts after your profile is approved.";
  // DEV-001 release 4: clients find a profile through the directory, so
  // Talk Now reaches the attorney only once the profile is listed in at
  // least one jurisdiction (the listing readiness read); the first fact that
  // keeps it unlisted says why.
  const rows = readiness.status === "ready" ? readiness.rows : null;
  const listed = rows === null ? null : listedAnywhere(rows);
  const firstGap =
    rows === null
      ? null
      : (rows
          .map((row) => listingGapsOf(row)[0])
          .find((gap) => gap !== undefined) ?? null);
  const listedHelp =
    rows !== null && rows.length === 0
      ? "Add a licence: you’re listed only where you hold one."
      : firstGap === null
        ? "You’re not listed yet. See what’s missing on your Overview."
        : `${
            gapText(firstGap, {
              jurisdiction: "this jurisdiction",
              approved: approved === true,
              licenseNumber: () => null,
            }).title
          }. See what’s missing on your Overview.`;
  const checks: readonly (readonly [string, boolean | null, string])[] = [
    ["Your profile is approved", approved, "Requests start after approval."],
    [
      "You’re listed in at least one jurisdiction",
      approved === false ? false : listed,
      approved === false ? AFTER_APPROVAL : listedHelp,
    ],
    [
      "At least one consultation option is set",
      offersReady === null ? null : offersReady.current.length > 0,
      "Set a length and price in Pricing.",
    ],
    [
      "Talk Now is available for your profile",
      scheduleReady === null
        ? null
        : approved === true && (scheduleReady.instant?.configured ?? false),
      approved === false
        ? AFTER_APPROVAL
        : "Talk Now isn\u2019t configured for your profile yet.",
    ],
    [
      "Talk Now is on",
      scheduleReady === null
        ? null
        : approved === true && (scheduleReady.instant?.on ?? false),
      approved === false
        ? AFTER_APPROVAL
        : "Turn on Talk Now in the workspace header while you can answer.",
    ],
  ];
  return (
    <>
      <h3 className="w-setgrp">Talk Now readiness</h3>
      <ul className="aw-rows" aria-label="Talk Now readiness">
        {checks.map(([label, ok, help]) => (
          <li className="set-row" key={label}>
            <div>
              <p className="b">{label}</p>
              {ok === true ? null : (
                <p className="xs subtle">
                  {ok === null ? "This could not be checked right now." : help}
                </p>
              )}
            </div>
            <div className="aw-row-acts">
              <Pill
                tone={
                  ok === true ? "success" : ok === null ? "neutral" : "warning"
                }
              >
                {ok === true
                  ? "Ready"
                  : ok === null
                    ? "Not checked"
                    : "Not yet"}
              </Pill>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

export default async function AttorneyNotificationsPage() {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/notifications");
  const view = await resolveAttorneyNotifications(ATTORNEY_CENTER_SOURCES);
  if (view.status === "sign-in-required") {
    return (
      <GateFrame title="Sign in to continue">
        <Text tone="muted">
          Notifications are available only to signed-in attorney accounts.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href="/sign-in?continuation=%2Fattorney%2Fnotifications"
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "denied") {
    // R3: a suspended attorney's own Notifications, read only.
    const own = await resolveSuspendedAttorneyNotifications(
      SUSPENDED_ATTORNEY_CENTER_SOURCES,
    );
    if (own.status === "ready") {
      return (
        <GateFrame title={CENTER_TITLE}>
          <Alert
            tone="warning"
            title="Your attorney profile is suspended"
            role="status"
          >
            While it is suspended you can&apos;t use the attorney workspace or
            take requests. You can still read your notifications here.
          </Alert>
          <CenterRows entries={own.entries} readOnly />
          <Cluster>
            <ButtonLink variant="primary" href={SUSPENDED_LINK}>
              Application status
            </ButtonLink>
          </Cluster>
        </GateFrame>
      );
    }
    return (
      <GateFrame title="Notifications not available">
        <Alert tone="warning" title="Not available" role="status">
          This account does not have access to the attorney workspace.
        </Alert>
      </GateFrame>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "notification.view_unavailable", {
      route: "/attorney/notifications",
      outcome: view.status,
    });
    return (
      <GateFrame title="Notifications unavailable">
        <Alert tone="error" title="Something went wrong" role="alert">
          Your notifications could not be shown right now. Please try again
          later.
        </Alert>
        {BACK}
      </GateFrame>
    );
  }
  const preferences = await resolveNotificationPreferences(PREFERENCE_SOURCES);
  return (
    <AttorneyWorkspace
      section="settings"
      titleId="attorney-notifications-title"
      title="Settings & help"
      width="settings"
    >
      <SettingsPanel
        current="/attorney/notifications"
        labelledBy="attorney-center-title"
      >
        <div className="w-seth">
          <h2 className="set-h" id="attorney-center-title">
            {CENTER_TITLE}
          </h2>
        </div>
        <p className="sm muted w-setlead">{CENTER_INTRO}</p>
        <CenterRows entries={view.entries} />
        <MarkShownRead
          notificationIds={view.entries.map((entry) => entry.id)}
        />
        <TalkNowReadiness />
        <h3 className="w-setgrp">Preferences</h3>
        {preferences.status === "ready" ? (
          <PreferenceSwitch
            action={setAttorneyEmailAction}
            enabled={preferences.attorneyEmail}
            title="New requests and consultation reminders"
            description="An email when a new request arrives and before each scheduled consultation. You still see them here. Payments, acceptances, cancellations and other essential updates are always emailed."
            rowClass="set-row"
            titleClass="b"
            descriptionClass="xs subtle"
          />
        ) : (
          <NotAvailableYet reason="your notification preferences could not be shown right now." />
        )}
      </SettingsPanel>
      {BACK}
    </AttorneyWorkspace>
  );
}
