// The notification center (MVP-001 S10; MBS section 15 deliverable 12C
// "user-facing notification/status surfaces"; MB section 98 "one canonical
// notification system and center"; TA section 47).
//
// Provider-neutral and injectable: each request hands in its own ports. A
// client reaches the center through the verified client of the request, an
// attorney through the unchanged Security Shell over the trusted session and
// the trusted attorney principal source (behind the attorney workspace's
// step-up gate). The database answers only the caller's own in-app
// Notifications (and requires aal2 of a User holding an Attorney or Staff
// Profile), newest first, at most 100, each with its link (the recipient's
// own Request or Consultation page) and the delivery state of its email twin;
// nothing about an address or a provider is ever answered or shown. An
// acknowledgement-required Notification can be acknowledged once; the
// database decides again and audits it. Reads are strict (an unexpected
// column or value makes the whole answer unavailable, never partly shown).
//
// DEV-001 pass 8 (the design's notification bell and its badge; PASS3
// NOT-1): the count of the caller's own unread in-app Notifications (the
// newest 100 the center shows, without a read marker) and marking read the
// ones the center showed. Both go through the same admission as the center;
// the database answers only the caller's own (aal2 for a User holding an
// Attorney or Staff Profile) and marks only the caller's own in-app
// Notifications, once (marking again writes nothing). The delivered and
// acknowledged states and the acknowledgement are unchanged.
//
// DEV-001 hosted E2E r116 R3: the suspension email links to the attorney
// notification center, which the workspace admission refuses to a suspended
// attorney. A suspended attorney (an active User whose own Attorney Profile
// is suspended, from the centralized account standing read through the
// request's own session) may now read their own center, and nothing else:
// no acknowledgement, no marking read, no other workspace read. The page's
// step-up gate still runs first (a suspended profile is an attorney
// principal there) and the database still answers only the caller's own
// Notifications at aal2. A removed profile is still refused.

import {
  resolveAttorneyWorkspaceAccess,
  type AttorneyPrincipalSource,
} from "./attorney-access.ts";
import { verifiedClientOf, type ClientIntakeSources } from "./client-intake.ts";
import { readFormFields } from "./form-operation.ts";
import {
  EMAIL_STATES,
  IN_APP_STATES,
  NOTIFICATION_TYPES,
  type EmailState,
  type InAppState,
  type NotificationType,
} from "./notifications.ts";
import {
  attempt,
  portFrom,
  rowsOf,
  type RowsResult,
} from "./professional-identity.ts";
import {
  isOneOf,
  isTimestamp,
  isUuid,
  readExact,
  readRows,
} from "./professional-records.ts";
import type { StepUpRequired } from "./session-assurance.ts";
import type { ServerSessionSource } from "./session.ts";
import {
  resolveAccountStanding,
  type AccountStandingSources,
} from "./workspace-routing.ts";

export const CENTER_COLUMNS = Object.freeze([
  "notification_id",
  "notification_type",
  "state",
  "critical",
  "ack_required",
  "created_at",
  "link_path",
  "email_state",
]);

// The database's own bound.
export const MAX_NOTIFICATIONS = 100;

// DEV-001 pass 8: notification_unread_count() and notification_mark_read().
export const UNREAD_COLUMNS = Object.freeze(["unread_count"]);
export const MARK_READ_COLUMNS = Object.freeze(["marked"]);

export const ACKNOWLEDGE_OUTCOMES = Object.freeze([
  "acknowledged",
  "already_acknowledged",
  "not_required",
  "not_found",
] as const);

// The recipient's own Request or Consultation page, or (MVP-001 S11,
// correction D14: complaint_received) the recipient's own complaints page.
// DEV-001 pass 5: or the attorney's own practice areas page or one of the
// attorney's own practice-area requests.
// DEV-001 pass 7: or the attorney's own application status page or
// Overview.
// DEV-001 release 6 staging fixes (F18): or the client's own payment record
// (refund_confirmed only; P4: and payment_review_opened).
// DEV-001 release 6 staging fixes (P3): or the attorney's pending time change
// on the Requests page (time_change_requested only).
const LINK_PATH =
  /^(?:\/attorney\/requests#time-change-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\/client\/payments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\/(?:client|attorney)\/(?:(?:requests|consultations)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|complaints)|\/attorney\/practice-areas(?:\/requests\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?|\/attorney\/(?:application|dashboard))$/;
const PRACTICE_AREA_TYPES: readonly string[] = Object.freeze([
  "practice_area_information_requested",
  "practice_area_request_decided",
  "practice_area_status_changed",
]);
const APPLICATION_LINKS: readonly string[] = Object.freeze([
  "/attorney/application",
  "/attorney/dashboard",
]);
const APPLICATION_TYPES: readonly string[] = Object.freeze([
  "application_submitted",
  "application_information_requested",
  "application_status_changed",
]);

export type CenterReads = {
  // notification_center()
  readonly center: () => Promise<RowsResult>;
  // DEV-001 pass 8: notification_unread_count()
  readonly unreadCount: () => Promise<RowsResult>;
};

export type AcknowledgeAnswer =
  | { readonly kind: "answer"; readonly outcome: string }
  | { readonly kind: "rejected" }
  | { readonly kind: "unreadable" };

export type CenterWrites = {
  // notification_acknowledge(p_notification_id)
  readonly acknowledge: (notificationId: string) => Promise<AcknowledgeAnswer>;
  // DEV-001 pass 8: notification_mark_read(p_notification_ids)
  readonly markRead: (
    notificationIds: readonly string[],
  ) => Promise<RowsResult>;
};

type SharedSources = {
  readonly reads: () => Promise<CenterReads | null>;
  readonly writes: () => Promise<CenterWrites | null>;
};

export type ClientCenterSources = SharedSources & {
  readonly clientIntake: ClientIntakeSources;
};

export type AttorneyCenterSources = SharedSources & {
  readonly session: ServerSessionSource;
  readonly attorney: AttorneyPrincipalSource;
};

// DEV-001 hosted E2E r116 R3: the read only center of a suspended attorney.
export type SuspendedAttorneyCenterSources = {
  readonly standing: AccountStandingSources;
  readonly reads: () => Promise<CenterReads | null>;
};

export type CenterEntry = {
  readonly id: string;
  readonly type: NotificationType;
  readonly state: InAppState;
  readonly critical: boolean;
  readonly acknowledgementRequired: boolean;
  readonly createdAt: string;
  readonly linkPath: string | null;
  readonly emailState: EmailState | null;
};

export type CenterView =
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" }
  | { readonly status: "ready"; readonly entries: readonly CenterEntry[] };

function readEntry(row: unknown): CenterEntry | null {
  const fields = readExact(row, CENTER_COLUMNS);
  if (fields === null) {
    return null;
  }
  const id = fields.get("notification_id");
  const type = fields.get("notification_type");
  const state = fields.get("state");
  const critical = fields.get("critical");
  const ack = fields.get("ack_required");
  const createdAt = fields.get("created_at");
  const link = fields.get("link_path");
  const email = fields.get("email_state");
  if (
    !isUuid(id) ||
    !isOneOf(NOTIFICATION_TYPES, type) ||
    !isOneOf(IN_APP_STATES, state) ||
    typeof critical !== "boolean" ||
    typeof ack !== "boolean" ||
    (state === "acknowledged" && !ack) ||
    !isTimestamp(createdAt) ||
    !(link === null || (typeof link === "string" && LINK_PATH.test(link))) ||
    // Only a complaint_received Notification links to a complaints page.
    (typeof link === "string" &&
      link.endsWith("/complaints") !== (type === "complaint_received")) ||
    // DEV-001 pass 5: and only a practice-area Notification to a
    // practice-area page.
    (typeof link === "string" &&
      link.startsWith("/attorney/practice-areas") !==
        PRACTICE_AREA_TYPES.includes(type)) ||
    // DEV-001 pass 7: only an application Notification to the application
    // status page or the Overview, and a withdrawn Request only to the
    // attorney's own Request page.
    (typeof link === "string" &&
      APPLICATION_LINKS.includes(link) !== APPLICATION_TYPES.includes(type)) ||
    (typeof link === "string" &&
      type === "request_withdrawn" &&
      !link.startsWith("/attorney/requests/")) ||
    // DEV-001 release 6 staging fixes (P3): only a requested time change
    // links to the Requests page's pending item.
    (typeof link === "string" &&
      link.startsWith("/attorney/requests#") !==
        (type === "time_change_requested")) ||
    (typeof link === "string" &&
      link.startsWith("/client/payments/") !==
        (type === "refund_confirmed" || type === "payment_review_opened")) ||
    !(email === null || isOneOf(EMAIL_STATES, email))
  ) {
    return null;
  }
  return Object.freeze({
    id,
    type,
    state,
    critical,
    acknowledgementRequired: ack,
    createdAt,
    linkPath: link as string | null,
    emailState: email as EmailState | null,
  });
}

const SIGN_IN_REQUIRED = Object.freeze({ status: "sign-in-required" } as const);
const DENIED = Object.freeze({ status: "denied" } as const);
const UNAVAILABLE = Object.freeze({ status: "unavailable" } as const);

type Admission =
  "granted" | typeof SIGN_IN_REQUIRED | typeof DENIED | typeof UNAVAILABLE;

async function admittedClient(
  sources: Pick<ClientCenterSources, "clientIntake">,
): Promise<Admission> {
  const client = await verifiedClientOf(sources.clientIntake);
  if ("clientId" in client) {
    return "granted";
  }
  return client.status === "sign-in-required"
    ? SIGN_IN_REQUIRED
    : client.status === "denied"
      ? DENIED
      : UNAVAILABLE;
}

async function admittedAttorney(
  sources: Pick<AttorneyCenterSources, "session" | "attorney">,
): Promise<Admission> {
  const access = await resolveAttorneyWorkspaceAccess({
    session: sources.session,
    attorney: sources.attorney,
  });
  if (access.status === "sign-in-required") {
    return SIGN_IN_REQUIRED;
  }
  if (access.status === "denied") {
    return DENIED;
  }
  return access.status === "granted" ? "granted" : UNAVAILABLE;
}

async function centerView(
  admit: () => Promise<Admission>,
  source: () => Promise<CenterReads | null>,
): Promise<CenterView> {
  try {
    const access = await admit();
    if (access !== "granted") {
      return access;
    }
    const reads = await portFrom(source);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(() => reads.center()));
    if (rows === null || rows.length > MAX_NOTIFICATIONS) {
      return UNAVAILABLE;
    }
    const entries = readRows(rows, readEntry);
    if (
      entries === null ||
      new Set(entries.map((entry) => entry.id)).size !== entries.length
    ) {
      return UNAVAILABLE;
    }
    return Object.freeze({ status: "ready", entries });
  } catch {
    return UNAVAILABLE;
  }
}

// The client's own in-app Notifications. It never throws.
export function resolveClientNotifications(
  sources: Pick<ClientCenterSources, "clientIntake" | "reads">,
): Promise<CenterView> {
  return centerView(() => admittedClient(sources), sources.reads);
}

// The attorney's own in-app Notifications. It never throws.
export function resolveAttorneyNotifications(
  sources: Pick<AttorneyCenterSources, "session" | "attorney" | "reads">,
): Promise<CenterView> {
  return centerView(() => admittedAttorney(sources), sources.reads);
}

// DEV-001 hosted E2E r116 R3: admitted only when the account standing names
// an active User whose own Attorney Profile is suspended.
async function admittedSuspendedAttorney(
  sources: Pick<SuspendedAttorneyCenterSources, "standing">,
): Promise<Admission> {
  const standing = await resolveAccountStanding(sources.standing);
  if (standing.status === "sign-in-required") {
    return SIGN_IN_REQUIRED;
  }
  if (standing.status !== "ready") {
    return UNAVAILABLE;
  }
  return standing.accountState === "active" && standing.attorney === "suspended"
    ? "granted"
    : DENIED;
}

// A suspended attorney's own in-app Notifications, read only. It never
// throws.
export function resolveSuspendedAttorneyNotifications(
  sources: SuspendedAttorneyCenterSources,
): Promise<CenterView> {
  return centerView(() => admittedSuspendedAttorney(sources), sources.reads);
}

// ---------------------------------------------------------------------------
// DEV-001 pass 8: the unread count and marking the shown ones read
// ---------------------------------------------------------------------------

export type UnreadView =
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" }
  | { readonly status: "ready"; readonly unread: number };

const isCount = (value: unknown, max: number): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) >= 0 &&
  (value as number) <= max;

async function unreadView(
  admit: () => Promise<Admission>,
  source: () => Promise<CenterReads | null>,
): Promise<UnreadView> {
  try {
    const access = await admit();
    if (access !== "granted") {
      return access;
    }
    const reads = await portFrom(source);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(() => reads.unreadCount()));
    if (rows === null || rows.length !== 1) {
      return UNAVAILABLE;
    }
    const unread = readExact(rows[0], UNREAD_COLUMNS)?.get("unread_count");
    return isCount(unread, MAX_NOTIFICATIONS)
      ? Object.freeze({ status: "ready", unread })
      : UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  }
}

// The client's own unread in-app Notifications (of the newest 100). It never
// throws.
export function resolveClientUnreadCount(
  sources: Pick<ClientCenterSources, "clientIntake" | "reads">,
): Promise<UnreadView> {
  return unreadView(() => admittedClient(sources), sources.reads);
}

// The attorney's own unread in-app Notifications (of the newest 100). It
// never throws.
export function resolveAttorneyUnreadCount(
  sources: Pick<AttorneyCenterSources, "session" | "attorney" | "reads">,
): Promise<UnreadView> {
  return unreadView(() => admittedAttorney(sources), sources.reads);
}

export type MarkReadState =
  | { readonly status: "marked"; readonly marked: number }
  | { readonly status: "invalid" }
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" };

// The ids a page asks to mark: 1 to 100 distinct Notification ids, nothing
// else.
export function isShownNotificationIds(
  value: unknown,
): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= MAX_NOTIFICATIONS &&
    value.every((id) => isUuid(id)) &&
    new Set(value).size === value.length
  );
}

async function markRead(
  admit: () => Promise<Admission>,
  source: () => Promise<CenterWrites | null>,
  value: unknown,
): Promise<MarkReadState> {
  try {
    if (!isShownNotificationIds(value)) {
      return Object.freeze({ status: "invalid" });
    }
    const ids = Object.freeze([...value]);
    const access = await admit();
    if (access !== "granted") {
      return access;
    }
    const writes = await portFrom(source);
    if (writes === null) {
      return UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(() => writes.markRead(ids)));
    if (rows === null || rows.length !== 1) {
      return UNAVAILABLE;
    }
    const marked = readExact(rows[0], MARK_READ_COLUMNS)?.get("marked");
    return isCount(marked, ids.length)
      ? Object.freeze({ status: "marked", marked })
      : UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  }
}

// Marks read the client's own in-app Notifications among the ones its center
// showed; the database writes nothing for anyone else's. It never throws.
export function markClientNotificationsRead(
  sources: Pick<ClientCenterSources, "clientIntake" | "writes">,
  notificationIds: unknown,
): Promise<MarkReadState> {
  return markRead(
    () => admittedClient(sources),
    sources.writes,
    notificationIds,
  );
}

// Marks read the attorney's own in-app Notifications among the ones its
// center showed; the database writes nothing for anyone else's. It never
// throws.
export function markAttorneyNotificationsRead(
  sources: Pick<AttorneyCenterSources, "session" | "attorney" | "writes">,
  notificationIds: unknown,
): Promise<MarkReadState> {
  return markRead(
    () => admittedAttorney(sources),
    sources.writes,
    notificationIds,
  );
}

export type AcknowledgeActionState =
  | { readonly status: "idle" }
  | {
      readonly status: "outcome";
      readonly outcome: (typeof ACKNOWLEDGE_OUTCOMES)[number];
    }
  | { readonly status: "unconfirmed" }
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" }
  | StepUpRequired;

export const INITIAL_ACKNOWLEDGE_STATE: AcknowledgeActionState = Object.freeze({
  status: "idle",
});

async function acknowledge(
  admit: () => Promise<Admission>,
  source: () => Promise<CenterWrites | null>,
  formData: FormData,
): Promise<AcknowledgeActionState> {
  try {
    const value = readFormFields(formData).get("notification");
    if (!isUuid(value) || formData.getAll("notification").length !== 1) {
      return Object.freeze({ status: "outcome", outcome: "not_found" });
    }
    const access = await admit();
    if (access !== "granted") {
      return access;
    }
    const writes = await portFrom(source);
    if (writes === null) {
      return UNAVAILABLE;
    }
    const answer = (await attempt(() => writes.acknowledge(value))) as
      AcknowledgeAnswer | undefined;
    if (answer?.kind === "rejected") {
      return UNAVAILABLE;
    }
    if (
      answer?.kind === "answer" &&
      isOneOf(ACKNOWLEDGE_OUTCOMES, answer.outcome)
    ) {
      return Object.freeze({ status: "outcome", outcome: answer.outcome });
    }
    return Object.freeze({ status: "unconfirmed" });
  } catch {
    return UNAVAILABLE;
  }
}

export function acknowledgeClientNotification(
  sources: ClientCenterSources,
  formData: FormData,
): Promise<AcknowledgeActionState> {
  return acknowledge(() => admittedClient(sources), sources.writes, formData);
}

export function acknowledgeAttorneyNotification(
  sources: AttorneyCenterSources,
  formData: FormData,
): Promise<AcknowledgeActionState> {
  return acknowledge(() => admittedAttorney(sources), sources.writes, formData);
}
