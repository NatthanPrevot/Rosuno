"use client";

// The design's focused consultation room (DEV-001 pass 3, ROOM-3; Room.dc.html
// header, stage and controls; E-D4): around the granted room's frame, the
// header ("Consultation with …", the path, length and type, "Private · not
// recorded"), the in-call timer to the scheduled end with the 5:00 and 1:00
// warnings, and once the scheduled time is over the "Room closes in"
// deadline panel; then the controls: Leave (the frame is unmounted; Join
// asks the server again), Report a problem and, for the attorney, End.
//
// Display only: the scheduled end and the room's closing are the server's
// stored instants, counted on the server-anchored clock; nothing ends here.
// The media provider owns the microphone and camera inside the frame. While
// the room is shown the page's automatic refresh is held (data-live-hold),
// so a refresh never remounts the frame; at the room's closing the countdown
// asks the server once for a fresh render.

import type { ReactNode } from "react";

import { AppLink } from "./app-link.tsx";
import { ServerCountdown, useServerNow } from "./countdown.tsx";
import { DeadlinePanel } from "./deadline-panel.tsx";
import { LocalTime } from "./local-time.tsx";
import { IN_CALL_WARNINGS } from "./timing.ts";

export type RoomFacts = {
  // "Consultation with {name}".
  readonly title: string;
  // "{Scheduled | Talk now} · {N} min · {type}".
  readonly meta: string;
  // The scheduled end (scheduled: the booking's end; Talk Now: the start
  // plus the length), null when unknown.
  readonly nominalEnd: string | null;
  // When the room closes (the end of the permitted window).
  readonly closesAt: string | null;
  // The server's clock reading at render.
  readonly serverNow: number;
  // The length, for the timer ("30 min").
  readonly lengthText: string | null;
  readonly reportHref: string;
};

export function RoomShell({
  facts,
  role,
  onLeave,
  endControl,
  children,
}: {
  readonly facts: RoomFacts;
  readonly role: "client" | "attorney";
  readonly onLeave: () => void;
  // The attorney's End (with its confirmation).
  readonly endControl?: ReactNode;
  // The room's frame.
  readonly children: ReactNode;
}) {
  const now = useServerNow(facts.serverNow);
  const end = facts.nominalEnd === null ? NaN : Date.parse(facts.nominalEnd);
  const over = now !== null && Number.isFinite(end) && now >= end;
  return (
    <section className="rz-room" aria-labelledby="room-title" data-live-hold="">
      <header className="row rz-room__head">
        <span className="stack rz-room__who">
          <span className="sm b" id="room-title">
            {facts.title}
          </span>
          <span className="xs subtle">{facts.meta}</span>
        </span>
        <span className="pill muted rz-room__private">
          Private · not recorded
        </span>
      </header>
      {facts.nominalEnd === null || over ? null : (
        <p className="sm rz-room__timer">
          <ServerCountdown
            deadline={facts.nominalEnd}
            serverNow={facts.serverNow}
            thresholds={IN_CALL_WARNINGS}
            onZero="none"
            suffix={` left${facts.lengthText === null ? "" : ` · ${facts.lengthText}`}`}
            fallback={
              <>
                {"Scheduled to end at "}
                <LocalTime at={facts.nominalEnd} style="time" />
              </>
            }
          />
        </p>
      )}
      {over && facts.closesAt !== null ? (
        <DeadlinePanel
          id="room-overrun"
          tone="late"
          title="Scheduled time is over"
          countdownLabel="Room closes in"
          deadline={facts.closesAt}
          serverNow={facts.serverNow}
          sub={
            <>
              {"The room closes at "}
              <LocalTime at={facts.closesAt} style="time" />.
            </>
          }
          flag={
            role === "attorney"
              ? "End the consultation to complete it."
              : undefined
          }
        />
      ) : null}
      <div className="rz-room__stage">{children}</div>
      <div className="row rz-room__ctl" role="group" aria-label="Room controls">
        <button className="btn btn-line btn-sm" type="button" onClick={onLeave}>
          Leave
        </button>
        <AppLink className="btn btn-quiet btn-sm" href={facts.reportHref}>
          Report a problem
        </AppLink>
        {endControl}
      </div>
      <p className="xs subtle rz-room__note">
        No recording, transcription or phone dial-in. Use the controls inside
        the room for your microphone and camera.
      </p>
    </section>
  );
}
