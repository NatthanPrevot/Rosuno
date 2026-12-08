// Consultation operations: one Consultation (MVP-001 S11; MBS section 16;
// DM section 2.4; PS section 30.4; PM rows 14 to 18 and 20).
//
// Rendered on the server for every request. The step-up gate comes first
// (aal2); access then needs manage_consultation_operations for the
// Consultation's jurisdiction (the database decides; another jurisdiction's,
// an unknown and a malformed id get the same not-found page). The page shows
// the state, how it ended, the times, since when an outcome may be recorded
// and on which basis, the attendance evidence summary the consultation room
// recorded, the latest payment state and the number of open review items.
// While the database reports an outcome recordable, the outcome command is
// offered with the codes the state admits; the database decides everything
// again on submission. Never a participant's identity or any content.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, the Bookings &
// consultations record): the design's record panel with the state pill, the
// time from which an outcome may be recorded as its key fact, the details,
// the attendance evidence and the payment facts, then the outcome command.
// DEV-001 pass 10: for a viewer who also holds finance access, the payment
// facts link the latest payment's record (staff_consultation_payment, under
// the finance reads' own authorization; nothing else of the payment).

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { resolveStaffConsultation } from "../../../../src/application/consultation-outcomes.ts";
import { resolveStaffTiming } from "../../../../src/application/consultation-timing.ts";
import { resolveFinanceConsultationPayment } from "../../../../src/application/finance-workspace.ts";
import { OPERATIONS_SOURCES } from "../../../../src/infrastructure/consultations/completion-adapter.ts";
import { STAFF_TIMING_SOURCES } from "../../../../src/infrastructure/consultations/consultation-timing-adapter.ts";
import {
  resolveStaffTimeChanges,
  staffSummaryOf,
} from "../../../../src/application/time-changes.ts";
import { STAFF_TIME_CHANGE_SOURCES } from "../../../../src/infrastructure/consultations/time-change-adapter.ts";
import {
  STAFF_MOVED_FROM,
  STAFF_TIME_CHANGE_TERM,
  staffStateTail,
  TAG_MOVED,
  TAG_TIME_CHANGE_REQUESTED,
  TIME_CHANGE_ITEM_LEAD,
} from "../../../../src/presentation/time-change-labels.ts";
import { FINANCE_SOURCES } from "../../../../src/infrastructure/payments/payment-adapter.ts";
import { AppLink } from "../../../../src/presentation/app-link.tsx";
import {
  outcomeLabelOf,
  WINDOW_BASIS_LABELS,
} from "../../../../src/presentation/completion-labels.ts";
import {
  durationText,
  PATH_LABELS,
} from "../../../../src/presentation/consultation-labels.ts";
import {
  staffEndedHowText,
  STAFF_DEADLINE_LABELS,
  timelineLabel,
} from "../../../../src/presentation/consultation-timing-labels.ts";
import { paymentStateText } from "../../../../src/presentation/payment-labels.ts";
import {
  Block,
  KeyFact,
  KeyValues,
  Note,
  RecordPanel,
} from "../../../../src/presentation/staff-workspace.tsx";
import {
  LocalTime,
  LocalZoneLabel,
} from "../../../../src/presentation/local-time.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import { refusalPage } from "../../frame.tsx";
import { RecordOutcomeForm, ShowEndNote } from "../forms.tsx";

export const metadata: Metadata = {
  title: "Consultation",
  robots: { index: false, follow: false },
};

const yes = (value: boolean) => (value ? "yes" : "no");

export default async function StaffConsultationPage({
  params,
}: {
  readonly params: Promise<{ readonly consultation: string }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp(
    "staff",
    "/staff/consultations/[consultation]",
    params,
  );
  const { consultation } = await params;
  const view = await resolveStaffConsultation(OPERATIONS_SOURCES, consultation);
  if (view.status === "not-found") {
    notFound();
  }
  if (view.status !== "ready") {
    return refusalPage(
      view,
      "/staff/consultations/[consultation]",
      "Consultation operations",
      params,
    );
  }
  const record = view.consultation;
  // DEV-001 pass 10: the payment record of the Consultation's latest payment,
  // read only for a viewer with finance access (the finance read's own
  // authorization), after the record itself; without it, no link.
  const paymentId = await resolveFinanceConsultationPayment(
    FINANCE_SOURCES,
    record.id,
  );
  // DEV-001 release 6 staging fixes (P2): the reference consultation timing's
  // timeline (staff_consultation_timing; the database decides the
  // capability); a legacy consultation has none.
  const timing = await resolveStaffTiming(STAFF_TIMING_SOURCES, record.id);
  // DEV-001 pass 3 (N-S1, N-S2): the window facts in the viewer's zone.
  const details: [ReactNode, ReactNode][] = [
    ["How soon", PATH_LABELS[record.path]],
    ...(record.durationMinutes === null
      ? []
      : ([["Duration", durationText(record.durationMinutes)]] as [
          ReactNode,
          ReactNode,
        ][])),
    ...(record.bookingStart === null || record.bookingEnd === null
      ? []
      : ([
          [
            "Booked time",
            <>
              <LocalTime at={record.bookingStart} />
              {" to "}
              <LocalTime at={record.bookingEnd} />
            </>,
          ],
        ] as [ReactNode, ReactNode][])),
    [
      "Started",
      record.startedAt === null ? (
        "Not started"
      ) : (
        <LocalTime at={record.startedAt} />
      ),
    ],
    [
      "Ended",
      record.endedAt === null ? "Not ended" : <LocalTime at={record.endedAt} />,
    ],
    [
      "How it ended",
      staffEndedHowText(
        outcomeLabelOf(record.outcomeCode),
        timing.status === "reference" ? timing.timeline.end : null,
      ) ?? "Not decided",
    ],
  ];
  // DEV-001 release 6 staging fixes (P3, MAIN:3004; STF:620, 1366): the
  // Consultation's time changes and Booking chain
  // (staff_consultation_time_changes; the database decides the capability):
  // the latest change's line, or where the Booking was moved from. Read
  // only; no staff action.
  const changes =
    record.path === "scheduled"
      ? await resolveStaffTimeChanges(STAFF_TIME_CHANGE_SOURCES, record.id)
      : null;
  const summary =
    changes !== null && changes.status === "ready"
      ? staffSummaryOf(changes.entries)
      : null;
  if (summary !== null && summary.latest !== null) {
    const latest = summary.latest;
    const waiting = latest.state === "awaiting_attorney";
    // The time it was asked to move from: the superseded Booking after an
    // accepted change, otherwise the current Booking.
    const from =
      latest.state === "accepted" ? summary.movedFrom : record.bookingStart;
    const tag = waiting
      ? TAG_TIME_CHANGE_REQUESTED
      : summary.moves > 0
        ? TAG_MOVED
        : null;
    details.push([
      STAFF_TIME_CHANGE_TERM,
      <>
        {`${TIME_CHANGE_ITEM_LEAD} `}
        {from === null ? null : (
          <>
            <LocalTime at={from} />
            {" → "}
          </>
        )}
        <LocalTime at={latest.startsAt} />
        {` ${staffStateTail(latest.state, latest.closedReason)}`}
        {waiting ? (
          <>
            {" "}
            <LocalTime at={latest.respondBy} />)
          </>
        ) : null}
        {tag === null ? null : (
          <>
            {" "}
            <span className="xs st-tag">{tag}</span>
          </>
        )}
      </>,
    ]);
  }
  if (summary !== null && summary.movedFrom !== null) {
    details.push([
      STAFF_MOVED_FROM,
      <LocalTime key="moved" at={summary.movedFrom} />,
    ]);
  }
  const attendance: [string, string][] = [
    ["Attorney joined", yes(record.attorneyJoined)],
    ["Client joined", yes(record.clientJoined)],
    ["Both present together", yes(record.bothPresent)],
    ["Either participant left", yes(record.eitherLeft)],
    ["Room sessions recorded", String(record.providerSessions)],
    ["Interruptions recorded", String(record.interruptions)],
  ];
  return (
    <RecordPanel
      titleId="staff-configuration-title"
      title="Consultation"
      sub={
        <>
          {`${PATH_LABELS[record.path]} · `}
          <LocalZoneLabel prefix="times in" />
        </>
      }
      pill={{ tone: "neutral", label: record.state }}
      back={{
        href: "/staff/consultations",
        label: "Consultation operations",
      }}
    >
      <KeyFact
        label="Outcome may be recorded"
        value={
          record.recordableSince === null ? (
            WINDOW_BASIS_LABELS.unavailable
          ) : (
            <>
              {"from "}
              <LocalTime at={record.recordableSince} />
              {` (${WINDOW_BASIS_LABELS[record.windowBasis]})`}
            </>
          )
        }
        attention={view.offeredCodes.length > 0}
      />
      <Block title="Details">
        <KeyValues items={details} />
      </Block>
      <Block title="Attendance evidence">
        <KeyValues items={attendance} />
        <Note>
          Attendance is what the consultation room recorded. Missing attendance
          is not proof by itself; the outcome is your decision, and an outcome
          the evidence contradicts needs your explicit confirmation.
        </Note>
      </Block>
      {timing.status === "legacy" ? null : (
        <Block title="Timeline">
          {timing.status !== "reference" ? (
            <p className="st-note">
              The consultation timeline could not be shown right now.
            </p>
          ) : (
            <>
              <KeyValues
                items={timing.timeline.deadlines.map(
                  (deadline) =>
                    [
                      STAFF_DEADLINE_LABELS[deadline.key] ?? deadline.key,
                      <LocalTime
                        key={deadline.key}
                        at={new Date(deadline.at).toISOString()}
                      />,
                    ] as [ReactNode, ReactNode],
                )}
              />
              <KeyValues
                items={timing.timeline.entries.map(
                  (entry, index) =>
                    [
                      <LocalTime
                        key={`at-${index}`}
                        at={new Date(entry.at).toISOString()}
                      />,
                      timelineLabel(entry, timing.timeline.end),
                    ] as [ReactNode, ReactNode],
                )}
              />
              {timing.timeline.end?.early === true &&
              record.state === "completed" ? (
                <p className="st-note">Completed · ended early</p>
              ) : null}
              {timing.timeline.end?.reasonCode === "other" &&
              timing.timeline.end.notePresent ? (
                <ShowEndNote consultation={record.id} />
              ) : null}
            </>
          )}
        </Block>
      )}
      <Block title="Payment and review">
        <KeyValues
          items={[
            ["Latest payment state", paymentStateText(record.paymentState)],
            ["Open review items", String(record.openExceptions)],
            ...(paymentId === null
              ? []
              : ([
                  [
                    "Payment",
                    <AppLink
                      key="payment"
                      className="link"
                      href={`/staff/finance/${paymentId}`}
                    >
                      Open the payment record
                    </AppLink>,
                  ],
                ] as const)),
          ]}
        />
      </Block>
      <Block title="Record the outcome">
        <RecordOutcomeForm consultation={record.id} codes={view.offeredCodes} />
        {view.offeredCodes.length > 0 ? null : (
          <p className="st-note">
            {record.endedAt !== null
              ? "This consultation already has an outcome."
              : record.recordableSince === null
                ? "No outcome can be recorded: the consultation's end cannot be derived."
                : "No outcome can be recorded yet: the participants can still proceed."}
          </p>
        )}
      </Block>
    </RecordPanel>
  );
}
