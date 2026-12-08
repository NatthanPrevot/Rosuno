// Picking a new time for one of the client's scheduled Consultations, and
// reviewing it (DEV-001 release 6 staging fixes, phase P3; P3 spec section
// 4.3; the owner's reference prototype MAIN:4458-4476, REQ:281, MAIN:4296).
//
// Rendered on the server for every request and never indexed. The verified
// client of the request decides access; the route segment only names which
// of the client's own Consultations, and another client's, an unknown and a
// malformed id get the same not-found page. While the server reports that a
// change can be requested (consultation_time_change_states), the booking
// panel in "time-change" mode offers the client's own selectable new starts
// (client_time_change_starts: the Booking's length and type are kept, the
// fee is unchanged); Continue opens the review of exactly that start
// (?slot=YYYYMMDDHHMM), which the server checks again on load ("This time is
// no longer available" with the picker again when it is not) and the
// request action and the database decide once more on Send. Nothing here
// holds, books or moves anything; the current Booking stays confirmed until
// the attorney accepts.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { resolveClientConsultationParties } from "../../../../../src/application/consultation-outcomes.ts";
import { resolveCounterpartZone } from "../../../../../src/application/consultation-request.ts";
import { resolveClientConsultation } from "../../../../../src/application/consultations.ts";
import {
  getShellView,
  type ShellView,
} from "../../../../../src/application/shell.ts";
import {
  canPickNewTime,
  pendingChange,
  resolveTimeChangeStarts,
  resolveTimeChangeView,
  slotInstantOf,
  slotKeyOf,
} from "../../../../../src/application/time-changes.ts";
import { CLIENT_OUTCOME_SOURCES } from "../../../../../src/infrastructure/consultations/completion-adapter.ts";
import { CLIENT_CONSULTATION_SOURCES } from "../../../../../src/infrastructure/consultations/consultation-adapter.ts";
import { CLIENT_TIME_CHANGE_SOURCES } from "../../../../../src/infrastructure/consultations/time-change-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../../../src/infrastructure/identity/server-session-source.ts";
import { logRequestEvent } from "../../../../../src/infrastructure/observability/request-log.ts";
import { REQUEST_SOURCES } from "../../../../../src/infrastructure/requests/consultation-request-adapter.ts";
import { BookingPanel } from "../../../../../src/presentation/booking-panel.tsx";
import {
  ClientAccount,
  ClientGate,
} from "../../../../../src/presentation/client-account.tsx";
import {
  firstNameOf,
  modalityText,
} from "../../../../../src/presentation/consultation-labels.ts";
import {
  Alert,
  AppLink,
} from "../../../../../src/presentation/design-system.tsx";
import { DualZoneTime } from "../../../../../src/presentation/dual-zone.tsx";
import { SitePage } from "../../../../../src/presentation/site-chrome.tsx";
import {
  CANNOT_BE_MOVED,
  CANT_MOVE_NOW,
  CURRENT_TIME_TERM,
  KEPT_NOTE,
  NEW_TIME_TERM,
  pendingOneAtATime,
  pickerHoldNote,
  pickerIntro,
  RESCHEDULE_PAGE_TITLE,
  RESCHEDULE_UNAVAILABLE,
  REVIEW_LEAD,
  reviewNote,
  TIME_GONE,
  VIEW_CONSULTATION,
} from "../../../../../src/presentation/time-change-labels.ts";
import { signOut } from "../../../../sign-in/actions.ts";
import { RequestTimeChangeForm } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Pick a new time",
  robots: { index: false, follow: false },
};

function Frame({
  session,
  consultationId,
  children,
}: {
  readonly session: ShellView["session"];
  readonly consultationId: string;
  readonly children: ReactNode;
}) {
  return (
    <SitePage session={session} signOut={signOut}>
      <ClientAccount area="consultations" heading={RESCHEDULE_PAGE_TITLE}>
        <AppLink
          className="link sm"
          href={`/client/consultations/${encodeURIComponent(consultationId)}`}
        >
          ← Back to the consultation
        </AppLink>
        {children}
      </ClientAccount>
    </SitePage>
  );
}

export default async function ClientReschedulePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly consultation: string }>;
  // Only the chosen start to review, and the notice after a refusal.
  readonly searchParams: Promise<{
    readonly slot?: string | readonly string[];
    readonly gone?: string | readonly string[];
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const { consultation } = await params;
  const { slot, gone } = await searchParams;
  const view = await resolveClientConsultation(
    CLIENT_CONSULTATION_SOURCES,
    consultation,
  );
  if (view.status === "not-found") {
    notFound();
  }
  // This page's own path after "/client/consultations/" (the sign-in
  // continuation; the sign-in page checks it again).
  const back = `${consultation}/reschedule`;
  if (view.status === "sign-in-required") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Sign in to continue">
          <p className="sm muted">
            Your consultation is available only to its signed-in client.
          </p>
          <AppLink
            className="btn btn-ink"
            href={`/sign-in?continuation=%2Fclient%2Fconsultations%2F${encodeURIComponent(back)}`}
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
        <ClientGate heading="Consultation not available">
          <Alert tone="warning" title="Not available" role="status">
            This account does not have access to this consultation.
          </Alert>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "consultation.view_unavailable", {
      route: "/client/consultations/[consultation]/reschedule",
      outcome: view.status,
    });
    return (
      <Frame session={shell.session} consultationId={consultation}>
        <Alert tone="error" title="Something went wrong" role="alert">
          This page could not be shown right now. Please try again later.
        </Alert>
      </Frame>
    );
  }
  const record = view.consultation;
  const parties = await resolveClientConsultationParties(
    CLIENT_OUTCOME_SOURCES,
  );
  const party =
    parties.status === "ready"
      ? (parties.parties.get(record.id) ?? null)
      : null;
  const first = firstNameOf(party?.attorneyName ?? null);
  const read =
    record.path === "scheduled"
      ? await resolveTimeChangeView(CLIENT_TIME_CHANGE_SOURCES, record.id)
      : null;
  if (read !== null && read.status === "unavailable") {
    await logRequestEvent("warn", "consultation.view_unavailable", {
      route: "/client/consultations/[consultation]/reschedule",
      operation: "resolveTimeChangeView",
      outcome: read.status,
    });
  }
  const change = read !== null && read.status === "ready" ? read.view : null;
  const consultationPath = `/client/consultations/${record.id}`;
  if (
    change === null ||
    record.bookingStart === null ||
    record.durationMinutes === null ||
    !canPickNewTime(change, change.serverNow)
  ) {
    // Nothing can be picked now: the reason the server reports, plainly.
    const note =
      change === null
        ? read !== null && read.status === "unavailable"
          ? "Rescheduling can’t be shown right now. Please try again in a moment."
          : CANNOT_BE_MOVED
        : pendingChange(change, change.serverNow)
          ? pendingOneAtATime(first)
          : change.requestUnavailable === "policy_unavailable"
            ? RESCHEDULE_UNAVAILABLE
            : change.requestUnavailable === "payment_unsettled"
              ? CANT_MOVE_NOW
              : CANNOT_BE_MOVED;
    return (
      <Frame session={shell.session} consultationId={record.id}>
        <section className="cx-card l-mt12-p22-24 rz-cx-panel">
          <Alert tone="neutral" title="Can’t pick a new time" role="status">
            {note}
          </Alert>
          <p className="l-mt10">
            <AppLink className="btn btn-line btn-sm" href={consultationPath}>
              {VIEW_CONSULTATION}
            </AppLink>
          </p>
        </section>
      </Frame>
    );
  }
  const attorneyZone =
    party === null
      ? null
      : await resolveCounterpartZone(REQUEST_SOURCES, {
          requestId: party.requestId,
        });
  const other = first ?? "the attorney";
  const current = (
    <DualZoneTime
      at={record.bookingStart}
      otherZone={attorneyZone}
      otherName={other}
      style="datetime"
    />
  );
  // The review of exactly the chosen start, checked again now: still one of
  // the client's selectable starts (client_time_change_starts for that one
  // minute).
  const chosen = typeof slot === "string" ? slotInstantOf(slot) : null;
  let stale = gone === "1";
  if (chosen !== null) {
    const check = await resolveTimeChangeStarts(
      CLIENT_TIME_CHANGE_SOURCES,
      record.id,
      chosen,
      new Date(Date.parse(chosen) + 60_000).toISOString(),
    );
    if (check.status === "ready" && check.starts.includes(chosen)) {
      return (
        <Frame session={shell.session} consultationId={record.id}>
          <section
            className="cx-card l-mt12-p22-24 rz-cx-panel"
            aria-labelledby="time-change-review"
          >
            <h2 className="h4" id="time-change-review">
              {`${REVIEW_LEAD} `}
              <DualZoneTime
                at={chosen}
                otherZone={attorneyZone}
                otherName={other}
                style="slot"
              />
              .
            </h2>
            <dl className="cux-more l-mt10">
              <div>
                <dt>{CURRENT_TIME_TERM}</dt>
                <dd>{current}</dd>
              </div>
              <div>
                <dt>{NEW_TIME_TERM}</dt>
                <dd>
                  <DualZoneTime
                    at={chosen}
                    otherZone={attorneyZone}
                    otherName={other}
                    style="datetime"
                  />
                </dd>
              </div>
              <div>
                <dt>Length and type</dt>
                <dd>{`${record.durationMinutes} min · ${modalityText(record.modality)}`}</dd>
              </div>
            </dl>
            <p className="sm l-mt10">{reviewNote(first)}</p>
            <div className="l-mt12">
              <RequestTimeChangeForm
                consultationId={record.id}
                slot={slotKeyOf(chosen)}
              />
            </div>
          </section>
        </Frame>
      );
    }
    stale = true;
  }
  return (
    <Frame session={shell.session} consultationId={record.id}>
      <section className="cx-card l-mt12-p18-22">
        <dl className="cux-more">
          <div>
            <dt>{CURRENT_TIME_TERM}</dt>
            <dd>{current}</dd>
          </div>
        </dl>
      </section>
      <div className="pm2-r rz-rq-chooser l-mt12" id="reschedule-chooser">
        <BookingPanel
          mode="time-change"
          name={other}
          attorneyId={party?.attorneyProfileId ?? record.id}
          jurisdictionId=""
          offers={[
            {
              modality: record.modality,
              durationMinutes: record.durationMinutes,
              // The fee does not change and is not shown here.
              listedPriceMinor: 0,
              currency: "USD",
            },
          ]}
          lengths={[record.durationMinutes]}
          types={[record.modality]}
          talkNow={false}
          schedule={true}
          nextOpening={null}
          attorneyZone={attorneyZone}
          initial={{
            tab: "scheduled",
            length: record.durationMinutes,
            type: record.modality,
            date: null,
            slot: null,
          }}
          continuation={{ kind: "time-change", consultationId: record.id }}
          timeChange={{
            consultationId: record.id,
            title: RESCHEDULE_PAGE_TITLE,
            intro: pickerIntro(first),
            keptNote: KEPT_NOTE,
            holdNote: pickerHoldNote(first),
            notice: stale ? TIME_GONE : null,
          }}
          syncAddress={false}
        />
      </div>
    </Frame>
  );
}
