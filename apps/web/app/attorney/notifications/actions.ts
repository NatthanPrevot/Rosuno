"use server";

// The attorney's notification center action (MVP-001 S10; MBS section 15
// deliverable 12C).
//
// The action first asks the step-up gate (MVP-001 S2); a session that is not
// stepped up gets one fixed refusal and nothing is handed to the use case.
// Otherwise it hands the submitted form (only the Notification id) and this
// request's trusted ports to the notification center use case, which
// re-establishes the attorney principal on the server and asks the database
// to acknowledge one of the attorney's own in-app Notifications that requires
// it (aal2; the database decides again and audits it). Next.js accepts this
// only as a POST request and applies its Server Action origin checks.
// DEV-001 pass 8: and the mark-read action below.

import { revalidatePath } from "next/cache";

import {
  acknowledgeAttorneyNotification,
  markAttorneyNotificationsRead,
  type AcknowledgeActionState,
  type MarkReadState,
} from "../../../src/application/notification-center.ts";
import type { StepUpRequired } from "../../../src/application/session-assurance.ts";
import { ATTORNEY_CENTER_SOURCES } from "../../../src/infrastructure/communications/communication-adapter.ts";
import { stepUpRefusal } from "../../account/gate.ts";

type Refusal = Exclude<Awaited<ReturnType<typeof stepUpRefusal>>, null>;

// DEV-001 pass 8: one guarded helper for both actions (the acknowledgement
// and the mark-read); only an acknowledgement revalidates the center.
async function gated<State extends { readonly status: string }>(
  operation: () => Promise<State>,
): Promise<State | Refusal> {
  const refusal = await stepUpRefusal("attorney");
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation();
  if (
    state.status === "outcome" &&
    (state as { readonly outcome?: unknown }).outcome === "acknowledged"
  ) {
    revalidatePath("/attorney/notifications");
  }
  return state;
}

export async function acknowledgeNotificationAction(
  _previous: AcknowledgeActionState,
  formData: FormData,
): Promise<AcknowledgeActionState> {
  return gated(() =>
    acknowledgeAttorneyNotification(ATTORNEY_CENTER_SOURCES, formData),
  );
}

// DEV-001 pass 8: opening the notification center marks the shown ones read.
// The step-up gate comes first (nothing is handed to the use case without
// it); the page hands over only the ids it showed; the use case
// re-establishes the attorney principal and the database marks only the
// attorney's own in-app Notifications at aal2, once (nothing for anyone
// else's). Nothing is revalidated.
export async function markShownNotificationsReadAction(
  notificationIds: readonly string[],
): Promise<MarkReadState | StepUpRequired> {
  return gated(() =>
    markAttorneyNotificationsRead(ATTORNEY_CENTER_SOURCES, notificationIds),
  );
}
