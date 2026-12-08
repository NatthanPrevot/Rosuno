"use client";

// Talk Now alerts in a background tab (DEV-001 pass 5; the owner's decision
// of 2026-11-29: an attorney stays available while the workspace tab is
// hidden, provided connectivity, presence detection and alerts stay
// reliable, and never indefinitely after the connection is lost).
//
// The workspace presence (app/attorney/presence.tsx) keeps polling while the
// tab is hidden; when a new Talk Now Request appears it calls alertTalkNow,
// which uses only what the browser already allows:
// - the tab title, while the tab is hidden, restored when it is visible
//   again, when the Request is decided or when it leaves the queue;
// - a desktop notification, only when the attorney already granted the
//   permission (through the explicit "Allow desktop alerts" button below)
//   and the tab is hidden; its text is the modality, the duration and the
//   response deadline only, never anything about the client;
// - a short two-tone chime through Web Audio, only when an audio context
//   started by an earlier gesture of the attorney in the workspace is
//   running; otherwise nothing sounds.
// Nothing is stored in the browser and nothing is sent: every decision is
// the server's.

import { createElement, useEffect, useState } from "react";

import type { IncomingEntry } from "../application/attorney-requests.ts";
import { durationText, modalityText } from "./request-labels.ts";

export const REQUEST_TITLE_PREFIX = "● Talk Now request — ";
export const OFF_TITLE_PREFIX = "Talk Now is off — ";
// DEV-001 release 6 staging fixes (P4 4.9): Talk Now is on but paused by the
// server's derived state (no full consultation fits, recovery time, in a
// consultation or connection lost).
export const PAUSED_TITLE_PREFIX = "Talk Now paused — ";

const PREFIXES = [
  REQUEST_TITLE_PREFIX,
  OFF_TITLE_PREFIX,
  PAUSED_TITLE_PREFIX,
] as const;

export type TitleAlert = "request" | "off" | "paused";

const TITLE_PREFIXES: Readonly<Record<TitleAlert, string>> = Object.freeze({
  request: REQUEST_TITLE_PREFIX,
  off: OFF_TITLE_PREFIX,
  paused: PAUSED_TITLE_PREFIX,
});

// DEV-001 release 6 staging fixes (P4 4.9; ATT CD-C1…C3): the derived states
// that pause Talk Now while the attorney's switch is on.
export const PAUSED_TALK_NOW_STATES = Object.freeze([
  "no_fit",
  "recovery",
  "busy",
  "away",
] as const);

// Whether Talk Now is on but paused by the server's derived state.
export function talkNowPaused(on: boolean, state: string | null): boolean {
  return (
    on &&
    state !== null &&
    PAUSED_TALK_NOW_STATES.some((paused) => paused === state)
  );
}

// The page's own title under any alert prefix this module added.
export function baseTitleOf(title: string): string {
  let base = title;
  for (;;) {
    const prefix = PREFIXES.find((p) => base.startsWith(p));
    if (prefix === undefined) {
      return base;
    }
    base = base.slice(prefix.length);
  }
}

// The alerting title over the page's own title.
export function alertTitle(kind: TitleAlert, title: string): string {
  return TITLE_PREFIXES[kind] + baseTitleOf(title);
}

// The Talk Now Requests of a poll answer not yet seen by this tab.
export function newInstantEntries(
  entries: readonly IncomingEntry[],
  seen: readonly string[],
): readonly IncomingEntry[] {
  return entries.filter(
    (entry) => entry.path === "instant" && !seen.includes(entry.id),
  );
}

// The notification body: the modality, the duration and the response
// deadline (already in the viewer's own time), nothing else.
export function notificationBody(
  modality: string,
  durationMinutes: number,
  respondBy: string | null,
): string {
  const head = `${modalityText(modality)} · ${durationText(durationMinutes)}`;
  return respondBy === null ? head : `${head} — respond by ${respondBy}`;
}

// The deadline's local time ("2:05 PM EST"); null when there is none.
// DEV-001 release 6 staging fixes (F6): in the attorney's preferred time
// zone when one is given, else the browser's own.
export function respondByText(
  decideBy: string | null,
  timeZone?: string,
): string | null {
  if (decideBy === null) {
    return null;
  }
  const at = new Date(decideBy);
  if (Number.isNaN(at.getTime())) {
    return null;
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(at);
}

function hidden(): boolean {
  return document.visibilityState !== "visible";
}

// Shows a title alert, only while the tab is hidden.
export function showTitleAlert(kind: TitleAlert): void {
  if (hidden()) {
    document.title = alertTitle(kind, document.title);
  }
}

// DEV-001 release 6 staging fixes (P4 4.9): removes one kind of title
// alert only (the paused alert once Talk Now is available again), leaving
// any other alert in place.
export function clearTitleAlert(kind: TitleAlert): void {
  if (document.title.startsWith(TITLE_PREFIXES[kind])) {
    document.title = document.title.slice(TITLE_PREFIXES[kind].length);
  }
}

// Restores the page's own title.
export function restoreTitle(): void {
  const base = baseTitleOf(document.title);
  if (base !== document.title) {
    document.title = base;
  }
}

// The chime's audio context, created or resumed only inside a gesture of
// the attorney (a pointer press in the workspace, the Talk Now switch, the
// desktop alerts button).
let chimeContext: AudioContext | null = null;

export function primeChime(): void {
  try {
    if (chimeContext === null) {
      const Context =
        typeof window !== "undefined" && "AudioContext" in window
          ? window.AudioContext
          : null;
      if (Context === null) {
        return;
      }
      chimeContext = new Context();
    }
    if (chimeContext.state === "suspended") {
      void chimeContext.resume().catch(() => undefined);
    }
  } catch {
    chimeContext = null;
  }
}

// Two short tones (under one second), only when the context is running.
function chime(): void {
  const context = chimeContext;
  if (context === null || context.state !== "running") {
    return;
  }
  try {
    const start = context.currentTime;
    for (const [frequency, offset] of [
      [880, 0],
      [660, 0.22],
    ] as const) {
      const tone = context.createOscillator();
      const gain = context.createGain();
      tone.type = "sine";
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start + offset);
      gain.gain.exponentialRampToValueAtTime(0.2, start + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.2);
      tone.connect(gain);
      gain.connect(context.destination);
      tone.start(start + offset);
      tone.stop(start + offset + 0.21);
    }
  } catch {
    // Silence is the safe answer.
  }
}

// The desktop alerts still on the screen, by Request, and how long one stays
// when the Request names no deadline.
let notices: readonly { readonly id: string; readonly notice: Notification }[] =
  [];
const NOTICE_MAX_MS = 300_000;

function closeNotice(id: string): void {
  const mine = notices.filter((held) => held.id === id);
  notices = notices.filter((held) => held.id !== id);
  for (const held of mine) {
    held.notice.close();
  }
}

// Closes every desktop alert this tab raised for a Talk Now Request.
export function closeTalkNowNotices(): void {
  for (const held of notices) {
    closeNotice(held.id);
  }
}

function desktopNotification(
  entry: IncomingEntry,
  navigate: (path: string) => void,
  timeZone?: string,
): void {
  if (
    !("Notification" in window && Notification.permission === "granted") ||
    !hidden()
  ) {
    return;
  }
  try {
    const notice = new Notification("Talk Now request", {
      body: notificationBody(
        entry.modality,
        entry.durationMinutes,
        respondByText(entry.decideBy, timeZone),
      ),
      tag: entry.id,
    });
    notice.onclick = () => {
      window.focus();
      notice.close();
      navigate(`/attorney/requests/${entry.id}`);
    };
    // DEV-001: a desktop alert is not left on the screen once the Request is
    // decided, past its deadline or the attorney is in the consultation: it is
    // closed with the workspace's own alert and, at the latest, at the
    // Request's response deadline.
    notices = [...notices, { id: entry.id, notice }];
    notice.onclose = () => {
      notices = notices.filter((held) => held.notice !== notice);
    };
    const deadline = entry.decideBy === null ? NaN : Date.parse(entry.decideBy);
    window.setTimeout(
      () => closeNotice(entry.id),
      Number.isFinite(deadline)
        ? Math.max(deadline - Date.now(), 0)
        : NOTICE_MAX_MS,
    );
  } catch {
    // A browser that refuses to show it leaves the title and the chime.
  }
}

// Alerts the attorney to a new Talk Now Request.
export function alertTalkNow(
  entry: IncomingEntry,
  navigate: (path: string) => void,
  timeZone?: string,
): void {
  showTitleAlert("request");
  desktopNotification(entry, navigate, timeZone);
  chime();
}

type Permission = "default" | "granted" | "denied" | "unsupported";

// The explicit "Allow desktop alerts" button of the Talk Now panel: the only
// place that asks the browser for the notification permission, and only on
// the attorney's click. Hidden once the permission is granted or denied.
export function TalkNowDesktopAlerts() {
  const [permission, setPermission] = useState<Permission | null>(null);
  useEffect(() => {
    setPermission(
      "Notification" in window ? Notification.permission : "unsupported",
    );
  }, []);
  if (permission !== "default") {
    return null;
  }
  const allow = () => {
    primeChime();
    Notification.requestPermission().then(
      (answer) => setPermission(answer),
      () => setPermission(Notification.permission),
    );
  };
  return createElement(
    "div",
    { className: "w-now2" },
    createElement(
      "span",
      { className: "xs muted" },
      "Desktop alerts tell you about a Talk Now request while this tab is in the background.",
    ),
    createElement(
      "button",
      { type: "button", className: "btn btn-line btn-sm", onClick: allow },
      "Allow desktop alerts",
    ),
  );
}
