// The attorney's consultations (MVP-001 S9; MBS section 14 "attorney
// consultation workspace"; DM section 2.4).
//
// Rendered on the server for every request and never indexed. The step-up
// gate comes first (MVP-001 S2); then the trusted session and the trusted
// attorney principal source decide access through the unchanged Security
// Shell. The page lists the attorney's own scheduled, ready and live
// Consultations, live first, with the state and the times the server reports
// (ready as soon as the server reports the window open: the browser never
// decides it), each linking to its own page. Nothing of the client's identity
// is shown.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, the attorney
// workspace Consultations): the workspace frame around the design's
// consultation rows grouped by their day (DEV-001 pass 10: the viewer's
// day and zone; each opens the consultation's own page), with the section's switch to past consultations
// and documents. A visitor the page does not admit sees the design's
// signed-out panel.

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  attorneyConsultationPathFor,
  displayStateOf,
  resolveAttorneyConsultations,
} from "../../../src/application/consultations.ts";
import { resolveTimingViews } from "../../../src/application/consultation-timing.ts";
import { ATTORNEY_CONSULTATION_SOURCES } from "../../../src/infrastructure/consultations/consultation-adapter.ts";
import { ATTORNEY_TIMING_SOURCES } from "../../../src/infrastructure/consultations/consultation-timing-adapter.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import {
  AttorneyGate,
  AttorneyWorkspace,
  CONSULTATION_PAGES,
  Pill,
  RowChevron,
} from "../../../src/presentation/attorney-workspace.tsx";
import {
  ATTORNEY_STATE_LABELS,
  durationText,
  LIST_INTRO,
  modalityText,
  NO_CONSULTATIONS,
  PATH_LABELS,
} from "../../../src/presentation/consultation-labels.ts";
import {
  Alert,
  AppLink,
  ButtonLink,
  Cluster,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { timingStatusOf } from "../../../src/presentation/consultation-timing-labels.ts";
import { JoinAction } from "../../../src/presentation/join-window.tsx";
import { LocalDayGroups } from "../../../src/presentation/local-day-groups.tsx";
import {
  LocalTime,
  LocalZoneLabel,
} from "../../../src/presentation/local-time.tsx";
import { RichText } from "../../../src/presentation/rich-text.tsx";
import { requireSteppedUp } from "../../account/gate.ts";

export const metadata: Metadata = {
  title: "Consultations",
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
    <AttorneyGate titleId="attorney-consultations-title" title={title}>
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

export default async function AttorneyConsultationsPage() {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/consultations");
  const view = await resolveAttorneyConsultations(
    ATTORNEY_CONSULTATION_SOURCES,
  );
  if (view.status === "sign-in-required") {
    return (
      <GateFrame title="Sign in to continue">
        <Text tone="muted">
          Consultations are available only to a signed-in account with attorney
          access.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href="/sign-in?continuation=%2Fattorney%2Fconsultations"
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <GateFrame title="Consultations not available">
        <Alert tone="warning" title="No consultations access" role="status">
          This account does not have access to attorney consultations.
        </Alert>
      </GateFrame>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "consultation.view_unavailable", {
      route: "/attorney/consultations",
      outcome: view.status,
    });
    return (
      <GateFrame title="Consultations unavailable">
        <Alert tone="error" title="Something went wrong" role="alert">
          Your consultations could not be shown right now. Please try again
          later.
        </Alert>
        {BACK}
      </GateFrame>
    );
  }
  // DEV-001 release 6 staging fixes (P2): one batched timing read; a
  // reference-model row also carries its one deadline's short line.
  const timings = await resolveTimingViews(
    ATTORNEY_TIMING_SOURCES,
    view.entries.map((entry) => entry.id),
  );
  return (
    <AttorneyWorkspace
      section="consultations"
      titleId="attorney-consultations-title"
      title="Consultations"
      width="medium"
      pages={{
        label: "Consultation pages",
        links: CONSULTATION_PAGES,
        current: "/attorney/consultations",
      }}
    >
      {/* DEV-001 pass 10 (PASS3 T0-3): times and days in the viewer's
          zone (UTC before the browser names it). */}
      <p className="xs subtle aw-lead">
        {`${LIST_INTRO} `}
        <LocalZoneLabel />.
      </p>
      {view.entries.length === 0 ? (
        <div className="w-box w-empty">
          <p className="sm b">{NO_CONSULTATIONS}</p>
        </div>
      ) : (
        <LocalDayGroups
          undatedLabel="Now"
          rows={view.entries.map((entry) => {
            const state = ATTORNEY_STATE_LABELS[displayStateOf(entry)];
            const timing = timings.get(entry.id);
            const status =
              timing === undefined
                ? null
                : timingStatusOf(timing, timing.server_now, {
                    attorney: null,
                    client: null,
                  });
            return {
              key: entry.id,
              at: entry.bookingStart,
              row: (
                <div className="w-cr">
                  <AppLink
                    className="w-crh"
                    href={attorneyConsultationPathFor(entry.id)}
                  >
                    <span className="w-crt num">
                      <b>
                        {entry.bookingStart === null ? (
                          entry.startedAt === null ? (
                            "Not started"
                          ) : (
                            <LocalTime at={entry.startedAt} style="datetime" />
                          )
                        ) : (
                          <LocalTime at={entry.bookingStart} style="time" />
                        )}
                      </b>
                      <span className="xs muted">
                        {entry.durationMinutes === null
                          ? ""
                          : durationText(entry.durationMinutes)}
                      </span>
                    </span>
                    <span className="col grow l-g1-minw0">
                      <span className="sm b ell">
                        {modalityText(entry.modality)}
                      </span>
                      <span className="xs muted ell">
                        {PATH_LABELS[entry.path]}
                      </span>
                      {status === null || status.line.length === 0 ? null : (
                        <span className="xs ell">
                          <RichText text={status.line} />
                        </span>
                      )}
                    </span>
                    <Pill tone={status?.pill == null ? state.tone : "warning"}>
                      {status?.pill ?? state.label}
                    </Pill>
                    <RowChevron />
                  </AppLink>
                  {/* DEV-001 pass 10 (PASS3 N-C5): Join once the server
                      reports the window open, else disabled with when it
                      opens. */}
                  <div className="row rz-w-crjoin">
                    <JoinAction
                      id={entry.id}
                      href={attorneyConsultationPathFor(entry.id)}
                      active={
                        displayStateOf(entry) === "ready" ||
                        displayStateOf(entry) === "live"
                      }
                      opensAt={entry.opensAt}
                    />
                  </div>
                </div>
              ),
            };
          })}
        />
      )}
      {BACK}
    </AttorneyWorkspace>
  );
}
