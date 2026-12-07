"use client";

// The derived Talk Now status (DEV-001 release 6 staging fixes, P4 4.9; ATT
// TNL and CD-C1…C3): the status label of the server's derived state and,
// while the switch is on but Talk Now is paused, why ("Paused · recovery
// time until 3:00 PM"), with times in the viewer's zone (the attorney's
// preferred zone in the attorney area). The server and the browser's first
// render show the times in UTC, as every LocalTime. Display only; every
// state is the server's.

import { useEffect, useState } from "react";

import type { TalkNowState } from "../application/attorney-schedule.ts";
import { useViewerZone, utcFallbackText, zonedText } from "./local-time.tsx";
import { TALK_NOW_STATE_LABELS, talkNowPausedText } from "./schedule-labels.ts";

export function talkNowStatusText(
  on: boolean,
  state: TalkNowState,
  stateUntil: string | null,
  nextProtectedStart: string | null,
  clock: (instant: string) => string,
): { readonly label: string; readonly paused: string | null } {
  return {
    label: TALK_NOW_STATE_LABELS[state],
    paused: on
      ? talkNowPausedText(state, stateUntil, nextProtectedStart, clock)
      : null,
  };
}

export function TalkNowStatus({
  on,
  state,
  stateUntil,
  nextProtectedStart,
}: {
  readonly on: boolean;
  readonly state: TalkNowState;
  readonly stateUntil: string | null;
  readonly nextProtectedStart: string | null;
}) {
  const zone = useViewerZone();
  const status = (clock: (instant: string) => string) =>
    talkNowStatusText(on, state, stateUntil, nextProtectedStart, clock);
  const [text, setText] = useState(() =>
    status((at) => utcFallbackText(at, "time")),
  );
  useEffect(() => {
    try {
      setText(
        talkNowStatusText(on, state, stateUntil, nextProtectedStart, (at) =>
          zonedText(at, "time", zone),
        ),
      );
    } catch {
      // The UTC text stays.
    }
  }, [on, state, stateUntil, nextProtectedStart, zone]);
  return (
    <>
      <span className="sm">{text.label}</span>
      {text.paused === null ? null : (
        <span className="xs muted" suppressHydrationWarning>
          {text.paused}
        </span>
      )}
    </>
  );
}
