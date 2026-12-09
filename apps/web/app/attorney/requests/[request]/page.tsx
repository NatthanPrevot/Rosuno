// One Request offered to the attorney, and the decision on it (MVP-001 S8;
// MBS section 13 "accept/decline action" and "attorney-facing
// request/acceptance UI"; DM section 9).
//
// Rendered on the server for every request and never indexed. The step-up
// gate comes first (MVP-001 S2); then the trusted session and the trusted
// attorney principal source decide access through the unchanged Security
// Shell. The route segment only names which of the attorney's own Requests to
// show; another attorney's, an unknown and a malformed id get the same
// not-found page. The page shows the state the database reports (expired as
// soon as the server reports a deadline passed, even before the expiry is
// recorded: the browser never decides it), the consultation asked for, how
// soon, the held time, the attorney-side price and platform fee, the server
// deadlines in UTC and, after acceptance, the consultation's state and time
// (MVP-001 S9: with one link to the consultation's own page, which decides
// its own access).
// While the Request awaits the attorney and is not past its deadline, the
// accept and decline forms are offered; the database decides again, with
// fresh evaluations, at the moment of the decision. Nothing of the client,
// their message or their Intake is shown (Packet section 3: counsel gate).
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, the attorney
// workspace request details): the workspace frame around the design's
// request panel (status, the consultation asked for, the deadline or held
// time, the facts, the counsel-gated client section and the decision). A
// visitor the page does not admit sees the design's signed-out panel.
//
// DEV-001 (journey fixes): the page refreshes itself while the Request can
// still be decided or its Consultation is being set up, and after a decision
// (the decision refreshes this page too) it shows the Consultation's own
// link at once: "Start and join" for Talk Now, "Open consultation" for a
// scheduled time. Times are also shown in the viewer's own time zone.
//
// DEV-001 pass 11 (PASS3 A-REQ-4; Attorney.dc.html "Your day"): for a
// scheduled Request, the attorney's own calendar on the held time's day (in
// the zone the schedule is shown in), from the existing calendar read of the
// week view (resolveScheduleZone and resolveScheduleWeek, each deciding
// access again), read after the Request: availability, time off, holds and
// bookings, with the zone named. Nothing of anyone else is shown.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  resolveAttorneyCounterpartZone,
  resolveAttorneyRequest,
} from "../../../../src/application/attorney-requests.ts";
import {
  resolveScheduleZone,
  type CalendarEntry,
} from "../../../../src/application/attorney-schedule.ts";
import { resolveScheduleWeek } from "../../../../src/application/participant-workspaces.ts";
import {
  zonedClockText,
  zonedDateOf,
  zoneShortName,
} from "../../../../src/application/zone-clock.ts";
import { attorneyConsultationPathFor } from "../../../../src/application/consultations.ts";
import { ATTORNEY_CONSULTATION_SOURCES } from "../../../../src/infrastructure/consultations/consultation-adapter.ts";
import { logRequestEvent } from "../../../../src/infrastructure/observability/request-log.ts";
import { ATTORNEY_REQUEST_SOURCES } from "../../../../src/infrastructure/requests/attorney-request-adapter.ts";
import { ATTORNEY_SCHEDULE_SOURCES } from "../../../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";
import { ENTRY_LABELS } from "../../../../src/presentation/schedule-labels.ts";
import {
  ACCEPTED_NOTE,
  ATTORNEY_REQUEST_PATH_LABELS,
  ATTORNEY_REQUEST_STATE_LABELS,
  CONSULTATION_PENDING_NOTE,
  CONSULTATION_STATE_LABELS,
  DECIDE_BY_NOTE,
  DETAIL_NOTE,
  durationText,
  EXPIRED_REQUEST_NOTE,
  modalityText,
  moneyText,
  respondByOf,
  utcText,
} from "../../../../src/presentation/attorney-request-labels.ts";
import {
  AttorneyGate,
  AttorneyWorkspace,
  Facts,
  ModalityTile,
  Pill,
} from "../../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  ButtonLink,
  Cluster,
  Text,
} from "../../../../src/presentation/design-system.tsx";
import {
  Countdown,
  ServerCountdown,
} from "../../../../src/presentation/countdown.tsx";
import { LiveRefresh } from "../../../../src/presentation/live-refresh.tsx";
import { CounterpartTime } from "../../../../src/presentation/dual-zone.tsx";
import { LocalTime } from "../../../../src/presentation/local-time.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import { DecisionPanel } from "./forms.tsx";
import { ClientMaterials } from "./materials-panel.tsx";

export const metadata: Metadata = {
  title: "Request",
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
    <AttorneyGate titleId="attorney-request-title" title={title}>
      {children}
    </AttorneyGate>
  );
}

const BACK = (
  <Cluster>
    <ButtonLink variant="tertiary" href="/attorney/requests">
      All requests
    </ButtonLink>
  </Cluster>
);

// DEV-001 pass 11 (A-REQ-4): the design's calendar semantics per entry kind.
const DAY_BARS = Object.freeze({
  window: "w-tlb sem-open",
  blackout: "w-tlb sem-off",
  hold: "w-tlb sem-hold",
  booking: "w-tlb sem-conf",
  consultation: "w-tlb sem-live",
  preparation: "w-tlb sem-prep",
  recovery: "w-tlb sem-rec",
  // DEV-001 release 6 staging fixes (P3): a time change's held new time.
  time_change: "w-tlb sem-hold",
} as const);

const DAY_LABEL = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
});

// The attorney's own calendar on the local day of a held time, in the zone
// the schedule is shown in; null when it cannot be read.
async function yourDayOf(slotStart: string): Promise<{
  readonly date: string;
  readonly zone: string;
  readonly entries: readonly CalendarEntry[];
} | null> {
  const zone = (await resolveScheduleZone(ATTORNEY_SCHEDULE_SOURCES)) ?? "UTC";
  const date = zonedDateOf(Date.parse(slotStart), zone);
  if (date === null) {
    return null;
  }
  const week = await resolveScheduleWeek(ATTORNEY_SCHEDULE_SOURCES, date, zone);
  if (week.status !== "ready" || week.days[0]?.date !== date) {
    return null;
  }
  return { date, zone, entries: week.days[0].entries };
}

export default async function AttorneyRequestPage({
  params,
}: {
  readonly params: Promise<{ readonly request: string }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/requests/[request]", params);
  const { request } = await params;
  const view = await resolveAttorneyRequest(ATTORNEY_REQUEST_SOURCES, request);
  if (view.status === "not-found") {
    notFound();
  }
  if (view.status === "sign-in-required") {
    return (
      <GateFrame title="Sign in to continue">
        <Text tone="muted">
          Requests are available only to a signed-in account with attorney
          access.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href={`/sign-in?continuation=%2Fattorney%2Frequests%2F${encodeURIComponent(request)}`}
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <GateFrame title="Request not available">
        <Alert tone="warning" title="No requests access" role="status">
          This account does not have access to attorney requests.
        </Alert>
      </GateFrame>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "attorney_decision.view_unavailable", {
      route: "/attorney/requests/[request]",
      outcome: view.status,
    });
    return (
      <GateFrame title="Request unavailable">
        <Alert tone="error" title="Something went wrong" role="alert">
          This request could not be shown right now. Please try again later.
        </Alert>
        {BACK}
      </GateFrame>
    );
  }
  const record = view.request;
  const state = ATTORNEY_REQUEST_STATE_LABELS[view.displayState];
  const instant = record.path === "instant";
  const respondBy = respondByOf(record.decideBy, record.slotStart);
  // DEV-001 pass 11 (A-REQ-4): the held time's day in the attorney's own
  // calendar.
  const day =
    record.path === "scheduled" && record.slotStart !== null
      ? await yourDayOf(record.slotStart)
      : null;
  // DEV-001 release 6 staging fixes (P4, 4.6; the client's stored display
  // zone): the client's zone for the "{time} for the client" line (null:
  // the attorney's time alone).
  const clientZone =
    record.slotStart === null
      ? null
      : await resolveAttorneyCounterpartZone(
          ATTORNEY_REQUEST_SOURCES,
          record.id,
        );
  // DEV-001 pass 3 (T0-1): the server's clock reading for the countdowns.
  const serverNow = ATTORNEY_CONSULTATION_SOURCES.clock();
  return (
    <AttorneyWorkspace
      section="requests"
      titleId="attorney-request-title"
      title="Request"
      width="medium"
    >
      {BACK}
      <LiveRefresh
        seconds={10}
        active={
          view.decidable ||
          (record.state === "accepted" && record.consultationId === null)
        }
      />
      <section className="w-box w-rdet" aria-label="Request details">
        <div className="w-rqd">
          <div className="row between l-g8">
            <span className="row l-g6">
              <Pill tone={state.tone}>{state.label}</Pill>
              <span className={instant ? "kind urgent" : "kind scheduled"}>
                {instant ? "Talk Now" : "Scheduled"}
              </span>
            </span>
          </div>
          <div className="row w-rqhead">
            <ModalityTile modality={record.modality} urgent={instant} large />
            <div className="col grow l-g1-minw0">
              <h2 className="w-rqn">{`${modalityText(record.modality)}, ${durationText(record.durationMinutes)}`}</h2>
              <p className="sm muted">
                {ATTORNEY_REQUEST_PATH_LABELS[record.path]}
              </p>
            </div>
          </div>
          {view.decidable && respondBy !== null ? (
            instant ? (
              <div className="w-cd">
                <div className="col grow l-g2">
                  <span className="sm b aw-urgent">
                    Respond by <LocalTime at={respondBy} style="time" /> (
                    <Countdown
                      until={respondBy}
                      fallback={utcText(respondBy)}
                      ended="time is up"
                      serverNow={serverNow}
                    />
                    )
                  </span>
                  <span className="xs muted">
                    Rosuno’s server decides when this request expires.
                  </span>
                </div>
              </div>
            ) : (
              <div className="w-hold">
                <span className="col grow l-g1">
                  {/* DEV-001 pass 3 (N-A5, section 1.2): the held time and
                      its countdown on the server's clock. */}
                  {/* DEV-001 release 6 staging fixes (CORRECTIONS-SPEC
                      item 8): the attorney's own deadline. */}
                  <span className="sm b">
                    Respond by <LocalTime at={respondBy} style="day-time" /> ·
                    not booked until you accept
                  </span>
                  <span className="xs">
                    <ServerCountdown
                      deadline={respondBy}
                      serverNow={serverNow}
                      fallback={utcText(respondBy)}
                    />{" "}
                    left to respond. Not booked until you accept.
                  </span>
                </span>
              </div>
            )
          ) : null}
          {view.displayState === "expired" ? (
            <p className="w-note warn">{EXPIRED_REQUEST_NOTE}</p>
          ) : null}
          <Facts
            items={[
              [
                "Consultation",
                `${modalityText(record.modality)}, ${durationText(record.durationMinutes)}`,
              ],
              ["How soon", ATTORNEY_REQUEST_PATH_LABELS[record.path]],
              [
                "Your price",
                moneyText(record.listedPriceMinor, record.currency),
              ],
              [
                "Platform fee",
                moneyText(record.platformFeeMinor, record.currency),
              ],
            ]}
          />
          <Facts
            items={[
              ...(record.slotStart === null || record.slotEnd === null
                ? []
                : ([
                    [
                      "Time",
                      <span key="time">
                        <LocalTime at={record.slotStart} style="day-time" />
                        {" to "}
                        <LocalTime at={record.slotEnd} style="time" />
                        <CounterpartTime
                          at={record.slotStart}
                          otherZone={clientZone}
                          otherName="the client"
                        />
                      </span>,
                    ],
                  ] as const)),
              [
                "Requested",
                <LocalTime
                  key="requested"
                  at={record.createdAt}
                  style="day-time"
                />,
              ],
              ...(record.decideBy === null
                ? []
                : ([
                    [
                      "Decide by",
                      <LocalTime
                        key="decide-by"
                        at={record.decideBy}
                        style="day-time"
                      />,
                    ],
                  ] as const)),
              ...(record.decidedAt === null
                ? []
                : ([
                    [
                      "Decided",
                      <LocalTime
                        key="decided"
                        at={record.decidedAt}
                        style="day-time"
                      />,
                    ],
                  ] as const)),
            ]}
          />
          {day === null ? null : (
            <details className="aw-yourday">
              <summary className="w-disc">
                {`Your day · ${DAY_LABEL.format(new Date(`${day.date}T00:00:00Z`))}`}
              </summary>
              {day.entries.length === 0 ? (
                <p className="xs subtle">Nothing else on this day.</p>
              ) : (
                <div className="w-ag">
                  {day.entries.map((entry) => (
                    <div
                      className="w-agr"
                      key={`${entry.kind}-${entry.id}-${entry.startsAt}`}
                    >
                      <span className="xs num muted">{`${zonedClockText(entry.startsAt, day.zone)}–${zonedClockText(entry.endsAt, day.zone)}`}</span>
                      <i
                        className={DAY_BARS[entry.kind]}
                        aria-hidden="true"
                      ></i>
                      <span className="sm b ell">
                        {ENTRY_LABELS[entry.kind]}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <p className="xs subtle">
                {`Times in ${day.zone} (${zoneShortName(day.zone, Date.parse(`${day.date}T12:00:00Z`))}).`}
              </p>
            </details>
          )}
          <div className="w-priv">
            <p className="lbl">From the client</p>
            {record.state === "accepted" ? (
              <ClientMaterials requestId={record.id} />
            ) : (
              <p className="sm muted aw-priv-note">{DETAIL_NOTE}</p>
            )}
          </div>
          {record.state === "accepted" ? (
            record.consultationState === null ? (
              <p className="w-note info">{CONSULTATION_PENDING_NOTE}</p>
            ) : (
              <>
                <p className="w-note info">{ACCEPTED_NOTE}</p>
                <Facts
                  items={[
                    [
                      "Status",
                      CONSULTATION_STATE_LABELS[record.consultationState],
                    ],
                    ...(record.bookingStart === null ||
                    record.bookingEnd === null
                      ? []
                      : ([
                          [
                            "Time",
                            <span key="time">
                              <LocalTime
                                at={record.bookingStart}
                                style="day-time"
                              />
                              {" to "}
                              <LocalTime at={record.bookingEnd} style="time" />
                            </span>,
                          ],
                        ] as const)),
                  ]}
                />
                {record.consultationId === null ? null : (
                  <div className="w-acts">
                    <ButtonLink
                      variant="primary"
                      href={attorneyConsultationPathFor(record.consultationId)}
                    >
                      {instant ? "Start and join" : "Open consultation"}
                    </ButtonLink>
                  </div>
                )}
              </>
            )
          ) : null}
          <DecisionPanel requestId={record.id} decidable={view.decidable} />
          <p className="xs subtle">{DECIDE_BY_NOTE}</p>
        </div>
      </section>
    </AttorneyWorkspace>
  );
}
