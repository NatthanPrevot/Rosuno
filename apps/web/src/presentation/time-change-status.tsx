// DEV-001 release 6 staging fixes, phase P3: the client's time-change status
// on the consultation page (P3 spec section 4.2; MAIN:4266-4269; REQ:106,
// 308; CLI:783, 820), from the server's consultation_time_change_states row.
//
// Presentation only: every state and instant comes from the server's read;
// the time left is worked out at the server's own clock reading and the page
// refreshes itself. Times are drawn in the viewer's zone ("(your time)") and,
// when it differs, the attorney's (DualZoneTime). Nothing here keeps state
// or decides anything; the withdrawal is the caller's own form.

import type { ReactNode } from "react";

import {
  clientTimeChangeStatusOf,
  type TimeChangeView,
} from "../application/time-changes.ts";
import { ClientPill } from "./client-account.tsx";
import { DualZoneTime } from "./dual-zone.tsx";
import {
  confirmedMovedLead,
  MOVED_LEAD,
  NOT_MOVED_TAIL,
  notMovedLead,
  PENDING_TITLE,
  pendingSub,
  PILL_CONFIRMED,
  respondsBy,
  ROW_CURRENT,
  rowRequested,
  TAG_TIME_CHANGE_REQUESTED,
  timeLeftText,
  TIMELINE_BY,
  TIMELINE_CONFIRMED,
  TIMELINE_NEW_TIME,
  timelineIfAccepts,
  timelineReviews,
  WITHDRAWN_NOTE,
} from "./time-change-labels.ts";

export function ClientTimeChangeStatus({
  view,
  first,
  attorneyZone,
  withdraw,
  joinOpen,
}: {
  readonly view: TimeChangeView;
  // The attorney's first name, or null.
  readonly first: string | null;
  // The attorney's zone for the dual-zone times (null: the viewer's alone).
  readonly attorneyZone: string | null;
  // The withdrawal form (drawn while the server reports it open).
  readonly withdraw: ReactNode;
  // Whether the Consultation's join window is open (it is ready): a change
  // that did not move it is no longer said.
  readonly joinOpen: boolean;
}) {
  const state = clientTimeChangeStatusOf(view, view.serverNow, joinOpen);
  const other = first ?? "the attorney";
  const time = (at: string) => (
    <DualZoneTime
      at={at}
      otherZone={attorneyZone}
      otherName={other}
      style="datetime"
    />
  );
  const movedEarlier =
    view.moved_from_start === null ? null : (
      <p className="sm">
        {`${confirmedMovedLead(first)} `}
        {time(view.moved_from_start)}.
      </p>
    );
  if (
    state === "pending" &&
    view.from_start !== null &&
    view.to_start !== null &&
    view.respond_by !== null
  ) {
    const left = timeLeftText(Date.parse(view.respond_by), view.serverNow);
    return (
      <section
        className="stack l-g8 rz-time-change"
        aria-labelledby="time-change-title"
      >
        <div className="row l-g8 l-fwrwrap">
          <ClientPill tone="success">{PILL_CONFIRMED}</ClientPill>
          <ClientPill tone="warning">{TAG_TIME_CHANGE_REQUESTED}</ClientPill>
        </div>
        <h3 className="h4" id="time-change-title">
          {PENDING_TITLE}
        </h3>
        <dl className="cux-more">
          <div>
            <dt>{ROW_CURRENT}</dt>
            <dd>{time(view.from_start)}</dd>
          </div>
          <div>
            <dt>{rowRequested(first)}</dt>
            <dd>{time(view.to_start)}</dd>
          </div>
        </dl>
        <p className="sm b">
          {`${respondsBy(first)} `}
          {time(view.respond_by)}
          {left === "" ? null : ` · ${left}`}
        </p>
        <p className="xs subtle">{pendingSub(first)}</p>
        <ol className="rz-timeline" aria-label="Time change progress">
          <li className="rz-timeline__item done">
            <span className="rz-timeline__dot" aria-hidden="true">
              ✓
            </span>
            <span className="rz-timeline__text">
              <span className="sm b">{TIMELINE_CONFIRMED}</span>
              <span className="xs subtle">{time(view.from_start)}</span>
            </span>
          </li>
          <li className="rz-timeline__item cur" aria-current="step">
            <span className="rz-timeline__dot" aria-hidden="true">
              ●
            </span>
            <span className="rz-timeline__text">
              <span className="sm b">{timelineReviews(first)}</span>
              <span className="xs subtle">
                {`${TIMELINE_BY} `}
                {time(view.respond_by)}
                {left === "" ? null : ` · ${left}`}
              </span>
            </span>
          </li>
          <li className="rz-timeline__item">
            <span className="rz-timeline__dot" aria-hidden="true">
              ○
            </span>
            <span className="rz-timeline__text">
              <span className="sm b">{TIMELINE_NEW_TIME}</span>
              <span className="xs subtle">{timelineIfAccepts(first)}</span>
            </span>
          </li>
        </ol>
        {view.withdrawOpen ? withdraw : null}
      </section>
    );
  }
  if (state === "moved" && view.to_start !== null) {
    return (
      <section className="stack l-g6 rz-time-change" aria-label="Time change">
        <p className="sm b" role="status">
          {`${MOVED_LEAD} `}
          {time(view.to_start)}.
        </p>
      </section>
    );
  }
  if (state === "not_moved" && view.from_start !== null) {
    return (
      <section className="stack l-g6 rz-time-change" aria-label="Time change">
        <p className="sm" role="status">
          {`${notMovedLead(first)} `}
          {time(view.from_start)}
          {`, ${NOT_MOVED_TAIL}`}
        </p>
        {movedEarlier}
      </section>
    );
  }
  if (state === "withdrawn") {
    return (
      <section className="stack l-g6 rz-time-change" aria-label="Time change">
        <p className="sm" role="status">
          {WITHDRAWN_NOTE}
        </p>
        {movedEarlier}
      </section>
    );
  }
  return movedEarlier === null ? null : (
    <section className="stack l-g6 rz-time-change" aria-label="Time change">
      {movedEarlier}
    </section>
  );
}
