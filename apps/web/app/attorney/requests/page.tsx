// The attorney's request queue (MVP-001 S8; MBS section 13 "attorney request
// queue").
//
// Rendered on the server for every request and never indexed. The step-up
// gate comes first (MVP-001 S2); then the trusted session and the trusted
// attorney principal source decide access through the unchanged Security
// Shell, and the database answers the attorney's own Requests waiting for a
// decision (aal2, an approved profile): the consultation asked for, how soon,
// the held time, the attorney-side price and platform fee with their
// currency, and the latest time to decide, every instant in UTC. A Request
// the server reports past its deadline is shown expired. Nothing of the
// client, their message or their Intake is shown (Packet section 3: counsel
// gate). The page reads no route parameter, query, header, or cookie of its
// own.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, the attorney
// workspace Requests): the workspace frame around the design's request list
// (Talk Now requests first, then scheduled ones by their deadline), each row
// opening the request's own page, beside the details panel. A visitor the
// page does not admit sees the design's signed-out panel.
//
// DEV-001 pass 9 (PASS3 A-REQ-3): the design's "Resolved" group below them:
// the attorney's 25 newest resolved Requests (attorney_requests_resolved,
// under the queue's own authorization), each with how it ended, the
// consultation asked for and its timing, opening the request's own page.
// Nothing of the client and no amount. When that read is unavailable the
// waiting Requests are shown as before, with a note.

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  attorneyRequestPathFor,
  resolveAttorneyQueue,
  resolveAttorneyResolvedRequests,
  type QueueEntry,
  type ResolvedEntry,
} from "../../../src/application/attorney-requests.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import { ATTORNEY_REQUEST_SOURCES } from "../../../src/infrastructure/requests/attorney-request-adapter.ts";
import {
  ATTORNEY_REQUEST_PATH_LABELS,
  DECIDE_BY_NOTE,
  durationText,
  modalityText,
  MORE_RESOLVED_NOTE,
  moneyText,
  NO_REQUESTS,
  QUEUE_INTRO,
  RESOLVED_OUTCOME_LABELS,
  RESOLVED_UNAVAILABLE_NOTE,
  respondByOf,
} from "../../../src/presentation/attorney-request-labels.ts";
import {
  AttorneyGate,
  AttorneyWorkspace,
  ModalityTile,
} from "../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  AppLink,
  ButtonLink,
  Cluster,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { LiveRefresh } from "../../../src/presentation/live-refresh.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import {
  attorneyChangeGroups,
  resolveAttorneyClientZones,
  resolveAttorneyTimeChanges,
  type AttorneyTimeChange,
} from "../../../src/application/time-changes.ts";
import { DualZoneTime } from "../../../src/presentation/dual-zone.tsx";
import { ATTORNEY_TIME_CHANGE_SOURCES } from "../../../src/infrastructure/consultations/time-change-adapter.ts";
import {
  attorneyEndedLine,
  MOVED_TO_LEAD,
  RECENT_TIME_CHANGES,
  RESPOND_BY,
  TAG_TIME_CHANGE_REQUESTED,
  TIME_CHANGE_ITEM_LEAD,
  TIME_CHANGES_HEADING,
  TIME_CHANGES_NOTE,
  timeLeftText,
} from "../../../src/presentation/time-change-labels.ts";
import { TimeChangeDecision } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Requests",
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
    <AttorneyGate titleId="attorney-requests-title" title={title}>
      {children}
    </AttorneyGate>
  );
}

const WORKSPACE = (
  <Cluster>
    <ButtonLink variant="tertiary" href="/attorney/dashboard">
      Back to Overview
    </ButtonLink>
  </Cluster>
);

// One Request in the design's list row: the consultation asked for, how
// soon, the held time and the latest time to decide. Nothing about the
// client is shown before acceptance.
function RequestRow({ entry }: { readonly entry: QueueEntry }) {
  const instant = entry.path === "instant";
  const respondBy = respondByOf(entry.decideBy, entry.slotStart);
  return (
    <AppLink
      className={instant ? "w-lrow u" : "w-lrow"}
      href={attorneyRequestPathFor(entry.id)}
    >
      <ModalityTile modality={entry.modality} urgent={instant} />
      <span className="col grow l-g1-minw0">
        <span className="row between l-g8">
          <span className="sm b ell">{`${modalityText(entry.modality)} · ${durationText(entry.durationMinutes)}`}</span>
          {entry.expiredDue ? (
            <span className="xs w-rst hold">Expired</span>
          ) : (
            <span className="xs subtle num">
              {moneyText(entry.listedPriceMinor, entry.currency)}
            </span>
          )}
        </span>
        <span className="xs muted ell">
          {entry.slotStart === null || entry.slotEnd === null ? (
            `${ATTORNEY_REQUEST_PATH_LABELS[entry.path]} · Now`
          ) : (
            <>
              {`${ATTORNEY_REQUEST_PATH_LABELS[entry.path]} · `}
              <LocalTime at={entry.slotStart} style="day-time" />
            </>
          )}
        </span>
        <span className={instant ? "xs w-dv u" : "xs"}>
          {respondBy === null ? (
            "Decide by: not shown"
          ) : instant ? (
            <>
              Decide by <LocalTime at={respondBy} style="day-time" />
            </>
          ) : (
            <>
              {/* DEV-001 pass 3 (N-A5): the held time, not booked yet;
                  DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 8):
                  named as the attorney's deadline. */}
              Respond by <LocalTime at={respondBy} style="day-time" /> · not
              booked until you accept
            </>
          )}
        </span>
      </span>
    </AppLink>
  );
}

// DEV-001 release 6 staging fixes (P3, ATT:1345, MAIN:4343, CON section
// 14): one client's time change waiting for the attorney (the anchor the
// time_change_requested notice links to): both times, the deadline with the
// time left at the server's clock, and the decision. No client detail.
// DEV-001 release 6 staging fixes (P3 limitations; P4 4.6): the proposed
// time also in the client's zone when it differs ("· 9:15 AM for the
// client"); the deadline stays the absolute instant.
function TimeChangeItem({
  change,
  clientZone,
}: {
  readonly change: AttorneyTimeChange;
  readonly clientZone: string | null;
}) {
  const left = timeLeftText(Date.parse(change.respondBy), change.serverNow);
  return (
    <div className="w-lrow" id={`time-change-${change.id}`}>
      <span className="col grow l-g1-minw0">
        <span className="row between l-g8">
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
          <span className="xs w-rst hold">{TAG_TIME_CHANGE_REQUESTED}</span>
        </span>
        <span className="xs">
          {`${RESPOND_BY} `}
          <LocalTime at={change.respondBy} style="day-time" />
          {left === "" ? null : ` · ${left}`}
        </span>
        <TimeChangeDecision
          timeChangeId={change.id}
          consultationId={change.consultationId}
          respondBy={change.respondBy}
        />
      </span>
    </div>
  );
}

// An answered or ended time change: the closed line ("Moved to {time}.",
// "Declined — the original time stays booked.", "Expired", withdrawn); the
// new time also in the client's zone when it differs.
function EndedTimeChange({
  change,
  clientZone,
}: {
  readonly change: AttorneyTimeChange;
  readonly clientZone: string | null;
}) {
  const line = attorneyEndedLine(
    change.state === "awaiting_attorney" ? "lapsed" : change.state,
    change.closedReason,
  );
  return (
    <AppLink
      className="w-lrow"
      href={`/attorney/consultations/${change.consultationId}`}
    >
      <span className="col grow l-g1-minw0">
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
        <span className="xs subtle">
          {line === MOVED_TO_LEAD ? (
            <>
              {`${MOVED_TO_LEAD} `}
              <DualZoneTime
                at={change.toStart}
                style="day-time"
                otherZone={clientZone}
                otherName="the client"
                ownLabel="with-other"
              />
              .
            </>
          ) : (
            line
          )}
        </span>
      </span>
    </AppLink>
  );
}

// DEV-001 pass 9: one resolved Request in the design's Resolved row: the
// consultation asked for, how it ended, its timing and when it was decided
// (or asked for). Nothing about the client is shown.
function ResolvedRow({ entry }: { readonly entry: ResolvedEntry }) {
  const outcome = RESOLVED_OUTCOME_LABELS[entry.outcome];
  return (
    <AppLink className="w-lrow" href={attorneyRequestPathFor(entry.id)}>
      <ModalityTile modality={entry.modality} urgent={false} />
      <span className="col grow l-g1-minw0">
        <span className="row between l-g8">
          <span className="sm b ell">{`${modalityText(entry.modality)} · ${durationText(entry.durationMinutes)}`}</span>
          <span className={`xs w-rst ${outcome.status}`}>{outcome.label}</span>
        </span>
        <span className="xs muted ell">
          {entry.slotStart === null ? (
            ATTORNEY_REQUEST_PATH_LABELS[entry.path]
          ) : (
            <>
              {`${ATTORNEY_REQUEST_PATH_LABELS[entry.path]} · `}
              <LocalTime at={entry.slotStart} style="day-time" />
            </>
          )}
        </span>
        <span className="xs subtle">
          {entry.decidedAt === null ? (
            <>
              Requested <LocalTime at={entry.createdAt} style="day-time" />
            </>
          ) : (
            <>
              Decided <LocalTime at={entry.decidedAt} style="day-time" />
            </>
          )}
        </span>
      </span>
    </AppLink>
  );
}

export default async function AttorneyRequestsPage() {
  // The queue belongs to each request on the server; never prerender it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/requests");
  const view = await resolveAttorneyQueue(ATTORNEY_REQUEST_SOURCES);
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
            href="/sign-in?continuation=%2Fattorney%2Frequests"
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <GateFrame title="Requests not available">
        <Alert tone="warning" title="No requests access" role="status">
          This account does not have access to attorney requests.
        </Alert>
        <Cluster>
          <ButtonLink variant="tertiary" href="/">
            Return to the home page
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "attorney_decision.view_unavailable", {
      route: "/attorney/requests",
      outcome: view.status,
    });
    return (
      <GateFrame title="Requests unavailable">
        <Alert
          tone="error"
          title="Your requests could not be opened"
          role="alert"
        >
          Your requests could not be read right now. Please try again later.
        </Alert>
        {WORKSPACE}
      </GateFrame>
    );
  }
  const instant = view.entries.filter((entry) => entry.path === "instant");
  const scheduled = view.entries.filter((entry) => entry.path === "scheduled");
  // DEV-001 pass 9: the Resolved group, under the same admission; without it
  // the waiting Requests are shown as before.
  const resolved = await resolveAttorneyResolvedRequests(
    ATTORNEY_REQUEST_SOURCES,
  );
  if (resolved.status !== "ready") {
    await logRequestEvent("warn", "attorney_decision.resolved_unavailable", {
      route: "/attorney/requests",
      outcome: resolved.status,
    });
  }
  // DEV-001 release 6 staging fixes (P3): the clients' time changes waiting
  // for the attorney, and the most recently answered; without the read the
  // Requests are shown as before.
  const changesRead = await resolveAttorneyTimeChanges(
    ATTORNEY_TIME_CHANGE_SOURCES,
  );
  if (changesRead.status !== "ready") {
    await logRequestEvent("warn", "attorney_decision.view_unavailable", {
      route: "/attorney/requests",
      operation: "resolveAttorneyTimeChanges",
      outcome: changesRead.status,
    });
  }
  const changes =
    changesRead.status === "ready"
      ? attorneyChangeGroups(changesRead.changes)
      : { awaiting: [], ended: [] };
  // DEV-001 release 6 staging fixes (P3 limitations): each change's client
  // zone (none readable: the attorney's time alone).
  const clientZones = await resolveAttorneyClientZones(
    ATTORNEY_TIME_CHANGE_SOURCES,
    [...changes.awaiting, ...changes.ended].map(
      (change) => change.consultationId,
    ),
  );
  const zoneOf = (change: AttorneyTimeChange) =>
    clientZones.get(change.consultationId) ?? null;
  return (
    <AttorneyWorkspace
      section="requests"
      titleId="attorney-requests-title"
      title="Requests"
      width="wide"
      waiting={
        view.entries.filter((entry) => !entry.expiredDue).length +
        changes.awaiting.length
      }
    >
      {/* DEV-001 performance pass: a safety net; the presence poll refreshes
          this page as soon as the Requests awaiting the attorney change. */}
      <LiveRefresh seconds={60} />
      <div className="w-reqgrid aw-reqgrid">
        <section className="w-box w-rlist" aria-label="Requests">
          {instant.length === 0 ? null : (
            <>
              <p className="w-grp u">Urgent · Talk Now</p>
              {instant.map((entry) => (
                <RequestRow key={entry.id} entry={entry} />
              ))}
            </>
          )}
          {scheduled.length === 0 ? null : (
            <>
              <p className="w-grp">Scheduled · by response deadline</p>
              {scheduled.map((entry) => (
                <RequestRow key={entry.id} entry={entry} />
              ))}
            </>
          )}
          {changes.awaiting.length === 0 ? null : (
            <>
              <p className="w-grp">{`${TIME_CHANGES_HEADING} · by response deadline`}</p>
              <p className="xs subtle">{TIME_CHANGES_NOTE}</p>
              {changes.awaiting.map((change) => (
                <TimeChangeItem
                  key={change.id}
                  change={change}
                  clientZone={zoneOf(change)}
                />
              ))}
            </>
          )}
          {view.entries.length === 0 && changes.awaiting.length === 0 ? (
            <div className="w-empty">
              <p className="sm b">{NO_REQUESTS}</p>
            </div>
          ) : null}
          {resolved.status !== "ready" ? (
            <p className="xs subtle">{RESOLVED_UNAVAILABLE_NOTE}</p>
          ) : resolved.entries.length === 0 ? null : (
            <>
              <p className="w-grp">Resolved</p>
              {resolved.entries.map((entry) => (
                <ResolvedRow key={entry.id} entry={entry} />
              ))}
              {resolved.more ? (
                <p className="xs subtle">{MORE_RESOLVED_NOTE}</p>
              ) : null}
            </>
          )}
          {changes.ended.length === 0 ? null : (
            <>
              <p className="w-grp">{`${TIME_CHANGES_HEADING} · ${RECENT_TIME_CHANGES}`}</p>
              {changes.ended.map((change) => (
                <EndedTimeChange
                  key={change.id}
                  change={change}
                  clientZone={zoneOf(change)}
                />
              ))}
            </>
          )}
        </section>
        <section className="w-box w-rdet" aria-label="Request details">
          <div className="w-empty">
            <p className="sm b">Select a request</p>
            <p className="xs muted">Details and actions appear here.</p>
          </div>
          <div className="w-rqd aw-rqnotes">
            <Text tone="muted">{QUEUE_INTRO}</Text>
            <Text size="small" tone="muted">
              {DECIDE_BY_NOTE}
            </Text>
            {WORKSPACE}
          </div>
        </section>
      </div>
    </AttorneyWorkspace>
  );
}
