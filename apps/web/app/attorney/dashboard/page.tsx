// The attorney's dashboard (MVP-001 S11 pass 2B; MBS section 18.3 "home /
// dashboard").
//
// Rendered on the server for every request and never indexed. The step-up
// gate comes first (MVP-001 S2); then the trusted session and the trusted
// attorney principal source decide access through the unchanged Security
// Shell. Each section is read by its existing use case with its own
// production sources, each deciding access again: the current and next
// Consultations, the Requests awaiting a decision, Instant mode and the
// availability of the next 14 days, the ledger-derived earnings, and the
// alerts (notifications waiting for an acknowledgement, reported problems not
// resolved, and what the attorney's own records say today with no reminder
// period applied). A section that cannot be read says so and the others are
// still shown. Nothing of a client's identity is shown; nothing changes here.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, the attorney
// workspace Overview): the workspace frame around the design's cards. The
// queue the Requests section reads and the Consultation list the
// Consultations section reads are kept as their own use cases answered them
// (the same single read each, through the same sources), so the design's
// "Needs your attention" and "Coming up" lists show their entries; the
// server clock the dashboard reads is kept likewise to draw the countdown
// ring. A visitor the page does not admit sees the design's signed-out panel.
//
// DEV-001: the design's performance panel, for the calendar month in UTC of
// that same server clock reading (no other clock is read): the Requests the
// attorney received in the month by outcome, "answered" being accepted and
// declined, and the Consultations that ended in it by outcome, read after the
// dashboard through the attorney's own activity counts
// (attorney_activity_counts, behind the Security Shell again). Counts only:
// no rate, rating, ranking or score. Beside them, the ledger-derived net of
// the earnings section, per currency and never added across currencies. When
// the counts cannot be read the panel says so and one log line with no
// attorney data is written; the rest of the dashboard is still shown.
//
// DEV-001 (journey fixes): the page refreshes itself every 15 seconds while
// visible; a Talk Now Request in the queue offers Accept and Decline (with a
// confirmation step) right on its row, posting the request page's own
// decision actions; a scheduled Request shows the earlier of its decide-by
// time and its start. Before approval, the performance panel says the counts
// become available after approval instead of reading them.
//
// DEV-001 pass 11 (PASS3 A-PROF-1; Attorney.dc.html Overview "To finish"):
// after approval, what is left to finish, from what the professional setup's
// listing card already reads and shows: each permitted length without a fee
// (the attorney's own offers), no weekly hours (the schedule the dashboard
// already read, kept like the queue), and each licensed jurisdiction where
// the public profile is not listed (the public profile read, as a visitor's
// page makes it), with the fact the attorney's own records give for it (the
// jurisdiction is not open yet, or no recorded determination says eligible
// there). These reads come after the dashboard and the activity counts, each
// deciding access again; one that cannot be read says so. With nothing left
// the card is the availability summary as before.
//
// DEV-001 pass 11 (PASS3 A-UP-2, A-UP-3): "Recent updates": the attorney's
// newest Notifications, from the notification read the dashboard already
// makes (kept by the wrapper), each with its link and time in the viewer's
// zone, above the alerts; and the performance panel's period switch (today,
// this week, this month, this year, each a whole UTC period of the
// dashboard's own clock reading, the activity read's own bound of 366 days):
// the one query value read, period, only chooses it, read strictly.
//
// DEV-001 release 4 (UX plan WP1 1.1): an attorney who is not approved is
// sent to the applicant hub (the application status page, in the design's
// application frame) instead of the Overview.
//
// DEV-001 release 4 (approved but not listed): a jurisdiction where the
// profile is not listed shows each live fact that keeps it unlisted (the
// attorney's own listing readiness read, by the directory's own rule; never
// a recorded determination, which listing does not use), each in plain words
// with its next action; and, once listed, a line when no approved practice
// area shows, which matters for the practice-area filters only.
//
// DEV-001 release 5 (pass 16e; hosted E2E D2, D5 and D6): the Overview says
// first whether the attorney is listed: "Your listing" names each
// jurisdiction where the profile is listed now, or says it isn't listed yet
// with what's left per jurisdiction (the waitlist and a paused jurisdiction
// in their own words, each fact with its next action), from the same
// listings and readiness read as the Public profile's "Listing and what to
// finish" card (read once, as before). "To finish" lists only what blocks
// booking: no fee for any length (an optional length without a fee is not a
// to-do) and no weekly hours (a date's extra hours are not weekly hours);
// the area-filter line stays. Talk Now is called Talk Now, the next opening
// is in the viewer's zone (the shared LocalTime) and counts are worded in
// the singular or plural.
//
// DEV-001 release 6, pass 18a (decision register row 38, Go live; the
// owner's directive of 2026-12-01): "Your listing" and "To finish" give way
// to the account-preparation checklist and marketplace activation panel
// (ActivationPanel, shared with the applicant workspace): the state, public
// listing and booking readiness each on its own line, the items by who acts
// with direct links, and Go live or Pause where the database's own readiness
// read allows it; the availability card is the availability summary only
// (hosted E2E r119 D3), and an approved practice area Rosuno no longer
// offers is said so (r119 D2).

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { resolveOwnPhoto } from "../../../src/application/attorney-photo.ts";
import {
  resolveListingReadiness,
  resolveProfessionalSetup,
} from "../../../src/application/attorney-professional.ts";
import {
  attorneyRequestPathFor,
  resolveAttorneyQueue,
  type AttorneyQueueView,
  type QueueEntry,
} from "../../../src/application/attorney-requests.ts";
import {
  hasWeeklyHours,
  resolveAttorneySchedule,
  resolveSchedulingSettings,
  responseHoursFactOf,
  type ScheduleView,
} from "../../../src/application/attorney-schedule.ts";
import { resolveAttorneyEarnings } from "../../../src/application/client-payments.ts";
import { resolveAttorneyComplaints } from "../../../src/application/complaints.ts";
import { resolveAttorneyOffers } from "../../../src/application/consultation-offers.ts";
import { resolveMarketplaceActivation } from "../../../src/application/marketplace-activation.ts";
import { resolvePracticeAreaOverview } from "../../../src/application/practice-areas.ts";
import {
  attorneyConsultationPathFor,
  displayStateOf,
  resolveAttorneyConsultations,
  type ConsultationEntry,
  type ConsultationListView,
} from "../../../src/application/consultations.ts";
import {
  resolveAttorneyNotifications,
  type CenterEntry,
  type CenterView,
} from "../../../src/application/notification-center.ts";
import {
  resolveAttorneyActivity,
  resolveAttorneyComplianceRecords,
  resolveAttorneyDashboard,
  type AttorneyDashboardSources,
  type Section,
} from "../../../src/application/participant-workspaces.ts";
import { ATTORNEY_CENTER_SOURCES } from "../../../src/infrastructure/communications/communication-adapter.ts";
import { ATTORNEY_COMPLAINT_SOURCES } from "../../../src/infrastructure/consultations/completion-adapter.ts";
import { ATTORNEY_CONSULTATION_SOURCES } from "../../../src/infrastructure/consultations/consultation-adapter.ts";
import { ATTORNEY_PRINCIPAL_SOURCE } from "../../../src/infrastructure/identity/attorney-principal-source.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../src/infrastructure/identity/server-session-source.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import { OFFER_SOURCES } from "../../../src/infrastructure/offers/consultation-offer-adapter.ts";
import { EARNINGS_SOURCES } from "../../../src/infrastructure/payments/payment-adapter.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { ATTORNEY_PROFESSIONAL_SOURCES } from "../../../src/infrastructure/professional/attorney-professional-adapter.ts";
import { ACTIVATION_SOURCES } from "../../../src/infrastructure/professional/marketplace-activation-adapter.ts";
import { PRACTICE_AREA_SOURCES } from "../../../src/infrastructure/professional/practice-area-adapter.ts";
import { ATTORNEY_REQUEST_SOURCES } from "../../../src/infrastructure/requests/attorney-request-adapter.ts";
import { ATTORNEY_SCHEDULE_SOURCES } from "../../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";
import { ATTORNEY_WORKSPACE_SOURCES } from "../../../src/infrastructure/workspaces/workspace-adapter.ts";
import {
  ACTIVITY_CHOICE_LABELS,
  ACTIVITY_CHOICES,
  activityChoiceOf,
  activityLabelOf,
  activityPeriodOf,
  ActivityPanel,
  AttorneyGate,
  AttorneyWorkspace,
  Calm,
  Card,
  CountdownRing,
  Pill,
  ringStepOf,
} from "../../../src/presentation/attorney-workspace.tsx";
import {
  ATTORNEY_STATE_LABELS,
  durationText,
  modalityText,
  PATH_LABELS,
} from "../../../src/presentation/consultation-labels.ts";
import {
  Alert,
  AppLink,
  ButtonLink,
  Cluster,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { checklistFromReads } from "../../../src/presentation/activation-facts.ts";
import { ActivationPanel } from "../../../src/presentation/activation-panel.tsx";
import {
  availabilityText,
  COMPLIANCE_ALERT_NOTE,
  countText,
  DASHBOARD_INTRO,
  EARNINGS_NOTE,
  evidenceAgedText,
  instantText,
  lapsedText,
  moneyText,
  nextDateText,
  NO_EARNINGS,
  openComplaintsText,
  openFindingsText,
  pendingText,
  SECTION_UNAVAILABLE,
  TIMES_NOTE,
  unacknowledgedText,
} from "../../../src/presentation/workspace-labels.ts";
import { respondByOf } from "../../../src/presentation/request-labels.ts";
import { notificationLabelFor } from "../../../src/presentation/communication-labels.ts";
import { LiveRefresh } from "../../../src/presentation/live-refresh.tsx";
// DEV-001 pass 10 (PASS3 T0-3): the queue's and "Coming up" rows' date
// badges and times in the viewer's zone.
import {
  LocalDateBadge,
  LocalTime,
} from "../../../src/presentation/local-time.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { GoLiveForm, PauseListingForm } from "../activation-form.tsx";
import { InlineDecision } from "../requests/[request]/forms.tsx";
import { TalkNowStatus } from "../../../src/presentation/talk-now-status.tsx";
import { resolveTimingViews } from "../../../src/application/consultation-timing.ts";
import {
  attorneyChangeGroups,
  pendingChange,
  resolveAttorneyClientZones,
  resolveAttorneyTimeChanges,
  resolveTimeChangeViews,
  type AttorneyTimeChange,
  type TimeChangeView,
} from "../../../src/application/time-changes.ts";
import { ATTORNEY_TIME_CHANGE_SOURCES } from "../../../src/infrastructure/consultations/time-change-adapter.ts";
import { DualZoneTime } from "../../../src/presentation/dual-zone.tsx";
import {
  RESPOND_BY,
  TAG_MOVED,
  TAG_TIME_CHANGE_REQUESTED,
  TIME_CHANGE_ITEM_LEAD,
  timeLeftText,
} from "../../../src/presentation/time-change-labels.ts";
import { ATTORNEY_TIMING_SOURCES } from "../../../src/infrastructure/consultations/consultation-timing-adapter.ts";
import {
  timingStatusOf,
  type TimingStatus,
} from "../../../src/presentation/consultation-timing-labels.ts";
import { RichText } from "../../../src/presentation/rich-text.tsx";

export const metadata: Metadata = {
  title: "Attorney dashboard",
  robots: { index: false, follow: false },
};

// Each section's existing use case, bound to its own production sources.
const DASHBOARD_SOURCES: AttorneyDashboardSources = Object.freeze({
  session: SUPABASE_SERVER_SESSION_SOURCE,
  attorney: ATTORNEY_PRINCIPAL_SOURCE,
  consultations: () =>
    resolveAttorneyConsultations(ATTORNEY_CONSULTATION_SOURCES),
  requests: () => resolveAttorneyQueue(ATTORNEY_REQUEST_SOURCES),
  schedule: () => resolveAttorneySchedule(ATTORNEY_SCHEDULE_SOURCES),
  earnings: () => resolveAttorneyEarnings(EARNINGS_SOURCES),
  notifications: () => resolveAttorneyNotifications(ATTORNEY_CENTER_SOURCES),
  complaints: () => resolveAttorneyComplaints(ATTORNEY_COMPLAINT_SOURCES),
  compliance: () =>
    resolveAttorneyComplianceRecords(ATTORNEY_WORKSPACE_SOURCES),
  clock: ATTORNEY_SCHEDULE_SOURCES.clock,
});

// DEV-001: what this request's dashboard read through its own sources, kept
// for the design's lists (each source still runs once, as the dashboard asks).
// DEV-001 pass 11: and the schedule, for the "To finish" card, and the
// notification center, for "Recent updates".
type Kept = {
  queue?: AttorneyQueueView;
  consultations?: ConsultationListView;
  schedule?: ScheduleView;
  notifications?: CenterView;
  now?: number;
};

function keepingSources(kept: Kept): AttorneyDashboardSources {
  return Object.freeze({
    ...DASHBOARD_SOURCES,
    consultations: async () =>
      (kept.consultations = await DASHBOARD_SOURCES.consultations()),
    requests: async () => (kept.queue = await DASHBOARD_SOURCES.requests()),
    schedule: async () => (kept.schedule = await DASHBOARD_SOURCES.schedule()),
    notifications: async () =>
      (kept.notifications = await DASHBOARD_SOURCES.notifications()),
    clock: () => (kept.now = DASHBOARD_SOURCES.clock()),
  });
}

// DEV-001 release 4: the applicant hub, for an attorney not approved yet.
const APPLICANT_HUB = "/attorney/application";

function GateFrame({ children }: { readonly children: ReactNode }) {
  return (
    <AttorneyGate titleId="attorney-dashboard-title" title="Dashboard">
      {children}
    </AttorneyGate>
  );
}

function Unavailable() {
  return <Text tone="muted">{SECTION_UNAVAILABLE}</Text>;
}

function readyOf<T>(section: Section<T>): T | null {
  return section.status === "ready" ? section.value : null;
}

function consultationText(entry: ConsultationEntry): string {
  return entry.durationMinutes === null
    ? modalityText(entry.modality)
    : `${modalityText(entry.modality)} · ${durationText(entry.durationMinutes)}`;
}

// One Request awaiting the attorney: the consultation asked for, its timing
// and the server's latest time to decide. Nothing about the client is shown
// before acceptance.
function QueueRow({
  entry,
  now,
}: {
  readonly entry: QueueEntry;
  readonly now: number | null;
}) {
  const instant = entry.path === "instant";
  const respondBy = respondByOf(entry.decideBy, entry.slotStart);
  const window =
    entry.decideBy === null
      ? NaN
      : // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 7): from
        // the instant the Request reached the attorney.
        Date.parse(entry.decideBy) - Date.parse(entry.offeredAt);
  const remaining =
    entry.decideBy === null || now === null
      ? NaN
      : Date.parse(entry.decideBy) - now;
  const minutes = Math.max(Math.ceil(remaining / 60000), 0);
  return (
    <div className={instant ? "w-qr u" : "w-qr"}>
      {instant && Number.isFinite(remaining) ? (
        <CountdownRing step={ringStepOf(remaining, window)}>
          {minutes < 1 ? "<1m" : `${minutes}m`}
        </CountdownRing>
      ) : entry.slotStart !== null ? (
        <LocalDateBadge timestamp={entry.slotStart} />
      ) : null}
      <div className="col grow l-g1-minw0">
        <span className="row l-g6-minw0">
          <span className="sm b ell">{`${modalityText(entry.modality)} · ${durationText(entry.durationMinutes)}`}</span>
          <span className={instant ? "kind urgent" : "kind scheduled"}>
            {instant ? "Talk Now" : "Scheduled"}
          </span>
        </span>
        <span className="xs muted ell">
          {entry.slotStart === null ? (
            PATH_LABELS[entry.path]
          ) : (
            <LocalTime at={entry.slotStart} style="day-time" />
          )}
        </span>
        {respondBy === null ? null : instant ? (
          <span className="xs w-qmeta u">
            Respond by <LocalTime at={respondBy} style="day-time" />
          </span>
        ) : (
          <span className="xs w-qmeta">
            {/* DEV-001 pass 3 (N-A5): the held time, not booked yet;
                DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 8):
                named as the attorney's deadline. */}
            Respond by <LocalTime at={respondBy} style="day-time" /> · not
            booked until you accept
          </span>
        )}
      </div>
      {instant ? (
        <InlineDecision
          requestId={entry.id}
          requestHref={attorneyRequestPathFor(entry.id)}
        />
      ) : null}
      <AppLink
        className="btn btn-line btn-sm"
        href={attorneyRequestPathFor(entry.id)}
      >
        Review
      </AppLink>
    </div>
  );
}

// DEV-001 release 6 staging fixes (P3, P3 spec 4.5): a client's time change
// waiting for the attorney: both times, the deadline and the time left; the
// decision is on the Requests page item it opens. DEV-001 release 6 staging
// fixes (P3 limitations; P4 4.6): the proposed time also in the client's zone
// when it differs; the deadline stays the absolute instant.
function TimeChangeRow({
  change,
  clientZone,
}: {
  readonly change: AttorneyTimeChange;
  readonly clientZone: string | null;
}) {
  const left = timeLeftText(Date.parse(change.respondBy), change.serverNow);
  return (
    <div className="w-qr">
      <LocalDateBadge timestamp={change.toStart} />
      <div className="col grow l-g1-minw0">
        <span className="row l-g6-minw0">
          <span className="sm b ell">
            {`${TIME_CHANGE_ITEM_LEAD} `}
            {change.fromStart === null ? null : (
              <LocalTime at={change.fromStart} style="day-time" />
            )}
            {" → "}
            <DualZoneTime
              at={change.toStart}
              style="day-time"
              otherZone={clientZone}
              otherName="the client"
              ownLabel="with-other"
            />
          </span>
          <span className="kind scheduled">{TAG_TIME_CHANGE_REQUESTED}</span>
        </span>
        <span className="xs w-qmeta">
          {`${RESPOND_BY} `}
          <LocalTime at={change.respondBy} style="day-time" />
          {left === "" ? null : ` · ${left}`}
        </span>
      </div>
      <AppLink
        className="btn btn-line btn-sm"
        href={`/attorney/requests#time-change-${change.id}`}
      >
        Review
      </AppLink>
    </div>
  );
}

// One upcoming Consultation in the design's "Coming up" row. DEV-001
// release 6 staging fixes (P3, ATT:1857): tagged "Time change requested"
// while a change is pending, or "Moved" after one.
function ComingRow({
  entry,
  change = null,
}: {
  readonly entry: ConsultationEntry;
  readonly change?: TimeChangeView | null;
}) {
  const state = ATTORNEY_STATE_LABELS[displayStateOf(entry)];
  const changeTag =
    change === null
      ? null
      : pendingChange(change, change.serverNow)
        ? TAG_TIME_CHANGE_REQUESTED
        : change.moved_from_start === null
          ? null
          : TAG_MOVED;
  return (
    <AppLink className="w-upr" href={attorneyConsultationPathFor(entry.id)}>
      {entry.bookingStart === null ? null : (
        <LocalDateBadge timestamp={entry.bookingStart} />
      )}
      <span className="col grow l-g0-minw0">
        <span className="sm b ell">
          {entry.bookingStart === null ? (
            PATH_LABELS[entry.path]
          ) : (
            <LocalTime at={entry.bookingStart} style="time" />
          )}
        </span>
        <span className="xs muted ell">{consultationText(entry)}</span>
      </span>
      {changeTag === null ? null : <span className="tag">{changeTag}</span>}
      <span className="tag">{state.label}</span>
    </AppLink>
  );
}

// The consultation in progress, or the next one: the design's "Next up".
// DEV-001 release 6 staging fixes (P2): a reference-model consultation also
// carries its one deadline's short line and the design's pill.
function NextUp({
  entry,
  timing = null,
}: {
  readonly entry: ConsultationEntry;
  readonly timing?: TimingStatus | null;
}) {
  const shown = displayStateOf(entry);
  const state = ATTORNEY_STATE_LABELS[shown];
  const active = shown === "live" || shown === "ready";
  return (
    <div className="w-next">
      <div className="row between l-g8">
        <span className="lbl">
          {active ? (
            "Now"
          ) : entry.bookingStart === null ? (
            "Next up"
          ) : (
            <>
              {"Next up · "}
              <LocalTime at={entry.bookingStart} style="day" />
            </>
          )}
        </span>
        <Pill tone={timing?.pill == null ? state.tone : "warning"}>
          {timing?.pill ?? state.label}
        </Pill>
      </div>
      {timing === null || timing.line.length === 0 ? null : (
        <p className="xs">
          <RichText text={timing.line} />
        </p>
      )}
      <div className="row aw-next-time">
        <span className="w-ntime num">
          {entry.bookingStart === null ? (
            PATH_LABELS[entry.path]
          ) : (
            <LocalTime at={entry.bookingStart} style="time" />
          )}
        </span>
      </div>
      <p className="xs muted">{consultationText(entry)}</p>
      <div className="row aw-next-acts">
        {/* DEV-001 pass 3 (A-UP-1, N-C5): Join goes straight to the room;
            before the room opens it is shown disabled with the opening
            time. */}
        {active ? (
          <AppLink
            className="btn btn-ink btn-sm"
            href={`${attorneyConsultationPathFor(entry.id)}#room`}
          >
            Join
          </AppLink>
        ) : (
          <>
            <button
              className="btn btn-ink btn-sm"
              type="button"
              disabled
              aria-describedby={`join-opens-${entry.id}`}
            >
              Join
            </button>
            <AppLink
              className="btn btn-quiet btn-sm"
              href={attorneyConsultationPathFor(entry.id)}
            >
              Details
            </AppLink>
          </>
        )}
        {active ? null : (
          <span
            className="xs subtle grow aw-next-note"
            id={`join-opens-${entry.id}`}
          >
            {entry.opensAt === null ? (
              "Join opens when the room opens"
            ) : (
              <>
                {"Join opens at "}
                <LocalTime at={entry.opensAt} style="day-time" />
              </>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

// DEV-001 pass 11 (A-UP-2): the feed dot of each Notification type.
const UPDATE_TONES: Readonly<Partial<Record<CenterEntry["type"], string>>> =
  Object.freeze({
    request_awaiting_decision: "w-fd hold",
    request_accepted: "w-fd ok",
    consultation_ready: "w-fd ok",
    request_declined: "w-fd muted",
    request_expired: "w-fd muted",
    request_withdrawn: "w-fd muted",
    consultation_cancelled: "w-fd muted",
  });

export default async function AttorneyDashboardPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly period?: string | string[] }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/dashboard", null, searchParams);
  const { period: chosen } = await searchParams;
  const choice = activityChoiceOf(chosen);
  const kept: Kept = {};
  const view = await resolveAttorneyDashboard(keepingSources(kept));
  if (view.status === "sign-in-required") {
    return (
      <GateFrame>
        <Text tone="muted">
          The dashboard is available only to a signed-in account with attorney
          access.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href="/sign-in?continuation=%2Fattorney%2Fdashboard"
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <GateFrame>
        <Alert tone="warning" title="Not available" role="status">
          This account does not have access to the attorney workspace.
        </Alert>
      </GateFrame>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "attorney_dashboard.unavailable", {
      route: "/attorney/dashboard",
      outcome: view.status,
    });
    return (
      <GateFrame>
        <Alert tone="error" title="Something went wrong" role="alert">
          Your dashboard could not be shown right now. Please try again later.
        </Alert>
      </GateFrame>
    );
  }
  const { dashboard } = view;
  const requests = readyOf(dashboard.requests);
  const consultations = readyOf(dashboard.consultations);
  const availability = readyOf(dashboard.availability);
  const earnings = readyOf(dashboard.earnings);
  const alerts = readyOf(dashboard.alerts);
  // The Requests the summary counts (one the server reports past its
  // deadline is not counted), as the queue listed them.
  const queue =
    requests !== null && kept.queue?.status === "ready"
      ? kept.queue.entries.filter((entry) => !entry.expiredDue)
      : [];
  const waiting =
    requests === null ? null : requests.instant + requests.scheduled;
  const now =
    kept.now !== undefined && Number.isFinite(kept.now) ? kept.now : null;
  // DEV-001: the owner's UI/UX design's performance panel: the calendar month
  // in UTC of the dashboard's own clock reading, read after the dashboard.
  // DEV-001 pass 11 (A-UP-3): or the chosen whole UTC period.
  const period = activityPeriodOf(choice, now);
  const activity = await resolveAttorneyActivity(
    ATTORNEY_WORKSPACE_SOURCES,
    period,
  );
  // DEV-001 release 4 (UX plan WP1 1.1): an attorney who is not approved
  // has no workspace Overview yet: the applicant hub (the application
  // status, in the application frame) is where the application continues.
  if (activity.status === "not-approved") {
    redirect(APPLICANT_HUB);
  }
  if (activity.status !== "ready") {
    await logRequestEvent("warn", "attorney_dashboard.unavailable", {
      route: "/attorney/dashboard",
      operation: "resolveAttorneyActivity",
      outcome: activity.status,
    });
  }
  // DEV-001 release 6 (pass 18a; decision register row 38, Go live): once
  // approved, the account-preparation checklist and marketplace activation
  // (the same panel as the applicant workspace), from the attorney's own
  // offers, the schedule kept above, the professional setup, the listing
  // readiness, the practice areas, the photo and the activation read (each
  // deciding access again). It replaces "Your listing" and "To finish"
  // (hosted E2E r119 D3: no status line is a to-do any more).
  // DEV-001 release 6 staging fixes (final retest): and the response hours
  // (the schedule's own settings read), so the checklist asks for them and
  // never says clients can book a time before they are confirmed.
  const [offers, setup, readiness, areas, activation, schedulingSettings] =
    activity.status === "ready"
      ? await Promise.all([
          resolveAttorneyOffers(OFFER_SOURCES),
          resolveProfessionalSetup(ATTORNEY_PROFESSIONAL_SOURCES),
          resolveListingReadiness(ATTORNEY_PROFESSIONAL_SOURCES),
          resolvePracticeAreaOverview(PRACTICE_AREA_SOURCES),
          resolveMarketplaceActivation(ACTIVATION_SOURCES),
          resolveSchedulingSettings(ATTORNEY_SCHEDULE_SOURCES),
        ])
      : [null, null, null, null, null, null];
  const photo =
    setup !== null && setup.status === "ready"
      ? await resolveOwnPhoto(ATTORNEY_PHOTO_SOURCES, setup.attorneyId)
      : null;
  const checklist =
    setup === null || areas === null
      ? null
      : checklistFromReads({
          stage: "approved",
          setup,
          rows:
            readiness !== null && readiness.status === "ready"
              ? readiness.rows
              : null,
          areas,
          offers,
          hours:
            kept.schedule?.status === "ready"
              ? hasWeeklyHours(kept.schedule.rules)
              : null,
          responseHours: responseHoursFactOf(schedulingSettings),
          photo,
          // The Overview passed the step-up gate: this session is verified.
          twoStep: "on",
          activation,
        });
  // DEV-001 pass 11 (A-UP-2): the newest Notifications the dashboard's own
  // notification read answered (newest first), six (the design's count).
  const updates =
    kept.notifications?.status === "ready"
      ? kept.notifications.entries.slice(0, 6)
      : null;
  // Every upcoming Consultation of the list, in its order.
  const coming =
    consultations !== null && kept.consultations?.status === "ready"
      ? kept.consultations.entries.filter(
          (entry) =>
            displayStateOf(entry) === "scheduled" &&
            entry.bookingStart !== null,
        )
      : [];
  // DEV-001 release 6 staging fixes (P3): the clients' time changes waiting
  // for the attorney ("Needs your attention") and the upcoming rows' tags.
  const changesRead = await resolveAttorneyTimeChanges(
    ATTORNEY_TIME_CHANGE_SOURCES,
  );
  const awaitingChanges =
    changesRead.status === "ready"
      ? attorneyChangeGroups(changesRead.changes).awaiting
      : [];
  // DEV-001 release 6 staging fixes (P3 limitations): each waiting change's
  // client zone (none readable: the attorney's time alone).
  const awaitingZones = await resolveAttorneyClientZones(
    ATTORNEY_TIME_CHANGE_SOURCES,
    awaitingChanges.map((change) => change.consultationId),
  );
  const comingChanges = await resolveTimeChangeViews(
    ATTORNEY_TIME_CHANGE_SOURCES,
    coming
      .filter((entry) => entry.path === "scheduled")
      .map((entry) => entry.id),
  );
  const current =
    consultations === null
      ? null
      : (consultations.active[0] ?? consultations.next);
  const currentTiming =
    current === null
      ? undefined
      : (await resolveTimingViews(ATTORNEY_TIMING_SOURCES, [current.id])).get(
          current.id,
        );
  const currentStatus =
    currentTiming === undefined
      ? null
      : timingStatusOf(currentTiming, currentTiming.server_now, {
          attorney: null,
          client: null,
        });
  return (
    <AttorneyWorkspace
      section="dashboard"
      titleId="attorney-dashboard-title"
      title="Overview"
      description={TIMES_NOTE}
      talk={availability === null ? null : availability.instantOn}
      waiting={waiting}
    >
      {/* DEV-001 performance pass: a safety net; the presence poll refreshes
          this page as soon as the Requests awaiting the attorney change. */}
      <LiveRefresh seconds={60} />
      <p className="xs subtle aw-lead">{DASHBOARD_INTRO}</p>
      {/* DEV-001 release 6 (pass 18a): the activation panel, first. */}
      {checklist === null ? null : (
        <ActivationPanel
          checklist={checklist}
          control={
            checklist.canGoLive ? (
              <GoLiveForm again={checklist.state === "paused"} />
            ) : checklist.canPause ? (
              <PauseListingForm />
            ) : null
          }
        />
      )}
      <div className="w-ov">
        <Card
          id="dashboard-requests"
          title="Needs your attention"
          count={waiting === null || waiting === 0 ? undefined : waiting}
          link={{ href: "/attorney/requests", label: "All requests" }}
          place="w-z7 w-att"
        >
          {requests === null ? (
            <Unavailable />
          ) : (
            <div className="w-ql">
              {queue.length === 0 && awaitingChanges.length === 0 ? (
                <Calm
                  title="You’re all caught up"
                  note={pendingText(requests.instant, requests.scheduled)}
                />
              ) : (
                <>
                  {queue.map((entry) => (
                    <QueueRow key={entry.id} entry={entry} now={now} />
                  ))}
                  {awaitingChanges.map((change) => (
                    <TimeChangeRow
                      key={change.id}
                      change={change}
                      clientZone={
                        awaitingZones.get(change.consultationId) ?? null
                      }
                    />
                  ))}
                </>
              )}
            </div>
          )}
        </Card>
        <Card
          id="dashboard-consultations"
          title="Up next"
          link={{ href: "/attorney/schedule/week", label: "Calendar" }}
          place="w-z5 w-today"
        >
          {consultations === null ? (
            <Unavailable />
          ) : current === null ? (
            <Calm
              title="No consultations coming up"
              note="Accepted requests appear here."
            />
          ) : (
            <>
              <NextUp entry={current} timing={currentStatus} />
              {consultations.active.length > 1 ? (
                <p className="xs muted">{`${consultations.active.length} consultations are in progress or ready to start.`}</p>
              ) : null}
            </>
          )}
        </Card>

        <Card
          id="dashboard-performance"
          title="Performance"
          link={{ href: "/attorney/earnings", label: "Earnings" }}
          place="w-z7 w-perf"
        >
          <div className="seg w-segsm" role="group" aria-label="Period">
            {ACTIVITY_CHOICES.map((option) => (
              <AppLink
                key={option}
                className={option === choice ? "on" : undefined}
                aria-current={option === choice ? "true" : undefined}
                href={
                  option === "month"
                    ? "/attorney/dashboard"
                    : `/attorney/dashboard?period=${option}`
                }
              >
                {ACTIVITY_CHOICE_LABELS[option]}
              </AppLink>
            ))}
          </div>
          <ActivityPanel
            month={
              period === null
                ? null
                : activityLabelOf(choice, period.from).label
            }
            phrase={
              period === null
                ? undefined
                : activityLabelOf(choice, period.from).phrase
            }
            activity={activity.status === "ready" ? activity.activity : null}
          />
          <p className="lbl aw-perf-ledger">Earnings in the ledger</p>
          {earnings === null ? (
            <Unavailable />
          ) : earnings.totals.length === 0 ? (
            <Calm title={NO_EARNINGS} />
          ) : (
            <div className="w-kpis">
              {earnings.totals.map((total) => (
                <div className="w-kpi" key={total.currency}>
                  <span className="xs muted">{`Net, ${total.currency}`}</span>
                  <b className="num">
                    {moneyText(total.netMinor, total.currency)}
                  </b>
                  <span className="xs subtle">Recorded in the ledger</span>
                </div>
              ))}
            </div>
          )}
          <div className="row w-defrow">
            <span className="xs subtle grow">{EARNINGS_NOTE}</span>
          </div>
        </Card>
        <Card
          id="dashboard-coming"
          title="Coming up"
          count={consultations === null ? undefined : coming.length}
          link={{
            href: "/attorney/consultations",
            label: "All consultations",
          }}
          place="w-z5 w-up"
        >
          {consultations === null ? (
            <Unavailable />
          ) : (
            <div className="w-uplw">
              <div
                className="w-upl"
                tabIndex={0}
                role="region"
                aria-label="Upcoming consultations, scrollable"
              >
                {coming.length === 0 ? (
                  <p className="sm muted aw-none">Nothing else booked yet.</p>
                ) : (
                  coming.map((entry) => (
                    <ComingRow
                      key={entry.id}
                      entry={entry}
                      change={comingChanges.get(entry.id) ?? null}
                    />
                  ))
                )}
              </div>
            </div>
          )}
        </Card>
        <Card id="dashboard-alerts" title="Recent updates" place="w-rec">
          {/* DEV-001 pass 11 (A-UP-2): the newest Notifications, then the
              alerts under their own label. */}
          {updates === null ? (
            <Unavailable />
          ) : updates.length === 0 ? (
            <p className="sm muted">
              Nothing yet. Updates about requests and consultations appear here.
            </p>
          ) : (
            <ul className="w-feed two">
              {updates.map((entry) => (
                <li key={entry.id}>
                  <span
                    className={UPDATE_TONES[entry.type] ?? "w-fd info"}
                    aria-hidden="true"
                  ></span>
                  <span className="col grow l-g0-minw0">
                    {entry.linkPath === null ? (
                      <span className="sm ell">
                        {notificationLabelFor(entry.type, "attorney")}
                      </span>
                    ) : (
                      <AppLink className="sm ell link" href={entry.linkPath}>
                        {notificationLabelFor(entry.type, "attorney")}
                      </AppLink>
                    )}
                  </span>
                  <span className="xs subtle num">
                    <LocalTime at={entry.createdAt} style="day-time" />
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="lbl aw-perf-ledger">Alerts</p>
          {alerts === null ? (
            <Unavailable />
          ) : (
            <ul className="w-feed">
              <li>
                <span
                  className={
                    alerts.unacknowledged === 0 ? "w-fd ok" : "w-fd hold"
                  }
                  aria-hidden="true"
                ></span>
                <span className="col grow l-g0-minw0">
                  <span className="sm">
                    {unacknowledgedText(alerts.unacknowledged)}
                  </span>
                </span>
                <AppLink className="link xs" href="/attorney/notifications">
                  Notifications
                </AppLink>
              </li>
              <li>
                <span
                  className={
                    alerts.openComplaints === 0 ? "w-fd ok" : "w-fd hold"
                  }
                  aria-hidden="true"
                ></span>
                <span className="col grow l-g0-minw0">
                  <span className="sm">
                    {openComplaintsText(alerts.openComplaints)}
                  </span>
                </span>
                <AppLink className="link xs" href="/attorney/complaints">
                  Reported problems
                </AppLink>
              </li>
              {alerts.compliance === null ? (
                <li>
                  <span className="w-fd" aria-hidden="true"></span>
                  <span className="col grow l-g0-minw0">
                    <span className="sm muted">
                      Your compliance records could not be read right now.
                    </span>
                  </span>
                  <AppLink className="link xs" href="/attorney/compliance">
                    Compliance
                  </AppLink>
                </li>
              ) : (
                <li>
                  <span
                    className={
                      alerts.compliance.lapsed +
                        alerts.compliance.evidenceAged >
                      0
                        ? "w-fd hold"
                        : "w-fd info"
                    }
                    aria-hidden="true"
                  ></span>
                  <span className="col grow l-g0-minw0 aw-feed-col">
                    <span className="sm">
                      {nextDateText(alerts.compliance.nextDate)}
                    </span>
                    {alerts.compliance.lapsed === 0 ? null : (
                      <Pill tone="warning">
                        {lapsedText(alerts.compliance.lapsed)}
                      </Pill>
                    )}
                    {alerts.compliance.evidenceAged === 0 ? null : (
                      <Pill tone="warning">
                        {evidenceAgedText(alerts.compliance.evidenceAged)}
                      </Pill>
                    )}
                    {alerts.compliance.openFindings === 0 ? null : (
                      <Pill tone="information">
                        {openFindingsText(alerts.compliance.openFindings)}
                      </Pill>
                    )}
                    <span className="xs muted">{COMPLIANCE_ALERT_NOTE}</span>
                  </span>
                  <AppLink className="link xs" href="/attorney/compliance">
                    Compliance
                  </AppLink>
                </li>
              )}
            </ul>
          )}
        </Card>
        <Card
          id="dashboard-availability"
          title="Availability"
          link={{ href: "/attorney/schedule", label: "Schedule" }}
          place="w-z5 w-todo"
        >
          {availability === null ? (
            <Unavailable />
          ) : (
            <div>
              <div className="w-todor">
                <span className="col grow l-g0-minw0">
                  <span className="sm">
                    {instantText(
                      availability.instantOn,
                      availability.instantConfigured,
                    )}
                  </span>
                  {/* DEV-001 release 6 staging fixes (P4 4.9): the derived
                      Talk Now status label and, while on, why it is
                      paused. */}
                  {availability.talkNowState === null ||
                  availability.instantOn === null ? null : (
                    <TalkNowStatus
                      on={availability.instantOn}
                      state={availability.talkNowState}
                      stateUntil={availability.stateUntil}
                      nextProtectedStart={availability.nextProtectedStart}
                    />
                  )}
                  <span className="xs muted">
                    Talk Now turns off when you sign out.
                  </span>
                </span>
              </div>
              <div className="w-todor">
                <span className="col grow l-g0-minw0">
                  <span className="sm">
                    {availabilityText(availability.windows, availability.days)}
                  </span>
                  {availability.nextWindow === null ? null : (
                    <span className="xs muted">
                      {"Next availability: "}
                      <LocalTime
                        at={availability.nextWindow.startsAt}
                        style="day-time"
                      />
                    </span>
                  )}
                  {availability.blackouts === 0 ? null : (
                    <span className="xs muted">{`${countText(availability.blackouts, "blackout", "blackouts")} in the same period.`}</span>
                  )}
                </span>
                <AppLink className="link sm" href="/attorney/schedule/week">
                  Week view
                </AppLink>
              </div>
            </div>
          )}
        </Card>
      </div>
    </AttorneyWorkspace>
  );
}
