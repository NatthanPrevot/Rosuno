"use server";

// The client's notification center action (MVP-001 S10; MBS section 15
// deliverable 12C).
//
// The acknowledge action hands the submitted form (only the Notification id)
// and this request's trusted ports to the notification center use case, which
// re-establishes the verified client on the server and asks the database to
// acknowledge one of the client's own in-app Notifications that requires it
// (the database decides again and audits it). Next.js accepts this only as a
// POST request and applies its Server Action origin checks. The previous
// state comes back from the browser and is never read. DEV-001 pass 8: and
// the mark-read action below. DEV-001 release 6 staging fixes (P4): and the
// Reminders preference (the consultation reminder email, on or off).

import { revalidatePath } from "next/cache";

import {
  acknowledgeClientNotification,
  markClientNotificationsRead,
  type AcknowledgeActionState,
} from "../../../src/application/notification-center.ts";
import {
  setReminderPreference,
  type PreferenceActionState,
} from "../../../src/application/preferences.ts";
import { CLIENT_CENTER_SOURCES } from "../../../src/infrastructure/communications/communication-adapter.ts";
import { PREFERENCE_SOURCES } from "../../../src/infrastructure/workspaces/preference-adapter.ts";

export async function acknowledgeNotificationAction(
  _previous: AcknowledgeActionState,
  formData: FormData,
): Promise<AcknowledgeActionState> {
  const state = await acknowledgeClientNotification(
    CLIENT_CENTER_SOURCES,
    formData,
  );
  if (state.status === "outcome" && state.outcome === "acknowledged") {
    revalidatePath("/client/notifications");
  }
  return state;
}

// DEV-001 pass 8: opening the notification center marks the shown ones read.
// The page hands over only the ids it showed; the use case re-establishes the
// verified client and the database marks only the client's own in-app
// Notifications, once (nothing for anyone else's). Nothing is revalidated:
// the bell's count is read again on the next page.
export async function markShownNotificationsReadAction(
  notificationIds: readonly string[],
): Promise<void> {
  await markClientNotificationsRead(CLIENT_CENTER_SOURCES, notificationIds);
}

// DEV-001 release 6 staging fixes (P4): the client's Reminders preference.
// Only "on" or "off" is handed over; the database derives the person,
// records the choice and audits it. Essential notifications are unaffected.
export async function setRemindersAction(
  _previous: PreferenceActionState,
  formData: FormData,
): Promise<PreferenceActionState> {
  const state = await setReminderPreference(PREFERENCE_SOURCES, formData);
  if (state.status === "saved") {
    revalidatePath("/client/notifications");
  }
  return state;
}
