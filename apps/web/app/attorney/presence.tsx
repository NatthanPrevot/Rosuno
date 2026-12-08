"use client";

// The attorney workspace presence (DEV-001; the owner's UI/UX design,
// UIUX-HANDOFF-P2 build_p8, Attorney.dc.html: the sidebar's Talk Now switch
// and the bottom-right Talk Now alert on every tab).
//
// Mounted once by the attorney layout, so it runs on every attorney page:
// - the heartbeat (./schedule/heartbeat.tsx): while a page is open (DEV-001
//   pass 5: hidden too) the server observes this session about every 30
//   seconds and renews Instant mode's server lease; the browser declares
//   nothing;
// - the Talk Now switch, drawn into the sidebar's own slot when the page has
//   one: on or off as the server's last answer says, posting the existing
//   Instant mode action; it is disabled until the attorney profile is
//   approved and while the platform has not configured Instant mode;
// - the incoming-request alert: while a page is open it asks the server
//   every 10 seconds for the Requests awaiting the attorney (the existing
//   queue read, through the step-up gate) and shows the most urgent Talk Now
//   Request with its server deadline counting down, Accept, Decline (with a
//   confirmation step) and, once accepted, Join (the Consultation's own
//   page, where Start opens the room at once);
// - DEV-001 pass 5 (the owner's decision of 2026-11-29: Talk Now stays
//   available in a background tab while presence and alerts stay reliable):
//   the poll keeps running while the tab is hidden, and a Talk Now Request
//   this tab has not seen yet raises the background alerts of
//   src/presentation/talk-now-alerts.ts (the tab title, a desktop
//   notification only when already permitted, a chime only after a gesture
//   in the workspace); when Instant mode lapsed without the attorney turning
//   it off, the status line and the hidden tab's title say so (DEV-001
//   release 4, pass 14b: the status line is in the sidebar's Talk Now card,
//   in local time);
// - DEV-001 pass 3 (A-WS-2): the sidebar's Requests count, where the page
//   has none of its own: the number of Requests that same read answers.
// - DEV-001 release 4: clients find an attorney through the directory, so
//   the switch cannot be turned on (only off) while the profile is listed in
//   no jurisdiction, and says why; whether it is listed is the server's
//   answer (the attorney's own listing readiness read, through the step-up
//   gate), asked when a page opens and after each change. The database's
//   own Instant mode rule is unchanged.
// Every decision is the server's: the alert posts the existing decision
// actions, and the countdown only displays the deadline the server gave.
// Nothing about the client is shown. Nothing is stored in the browser.

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";

import {
  INITIAL_DECISION_STATE,
  type DecisionActionState,
  type IncomingEntry,
  type IncomingView,
} from "../../src/application/attorney-requests.ts";
import { INITIAL_SCHEDULE_STATE } from "../../src/application/attorney-schedule.ts";
import { AppLink } from "../../src/presentation/app-link.tsx";
import { decisionMessage } from "../../src/presentation/attorney-request-labels.ts";
import { remainingText, useNow } from "../../src/presentation/countdown.tsx";
import {
  LocalTime,
  useViewerZone,
} from "../../src/presentation/local-time.tsx";
import {
  durationText,
  modalityText,
} from "../../src/presentation/request-labels.ts";
import {
  alertTalkNow,
  clearTitleAlert,
  newInstantEntries,
  primeChime,
  closeTalkNowNotices,
  restoreTitle,
  showTitleAlert,
  talkNowPaused,
} from "../../src/presentation/talk-now-alerts.ts";
import type { HeartbeatState } from "../../src/application/attorney-schedule.ts";
import {
  acceptRequestAction,
  declineRequestAction,
  presenceTick,
} from "./requests/actions.ts";
import { setInstantMode } from "./schedule/actions.ts";
import { describeHeartbeat, INTERVAL_MS } from "./schedule/heartbeat.tsx";

const POLL_MS = 10000;
const RING_STEPS = 12;

// The sidebar's slots for the switch and (DEV-001 release 4, pass 14b) for
// Talk Now's status line (fixed ids in the frame).
const SWITCH_SLOT = "aw-talk-switch";
const CHECK_SLOT = "aw-talk-status";
// DEV-001 pass 3 (A-WS-2): the sidebar's slot for the Requests count.
const COUNT_SLOT = "aw-requests-count";

function useSlot(id: string): HTMLElement | null {
  const pathname = usePathname();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setSlot(document.getElementById(id));
  }, [id, pathname]);
  return slot;
}

// DEV-001 release 6 (pass 17a; the owner's directive: a pressed button never
// waits behind the presence). Next.js runs Server Actions one at a time, so
// the poll, the heartbeat and the listing status, each its own action, used
// to queue four to six actions after every page load, and every button the
// attorney pressed waited behind them. They are now one call per tick
// (presenceTick, through one step-up gate), with the cadences the owner set
// on 2026-11-29 kept:
// - the incoming poll on every tick, every 10 seconds (hidden too), at once
//   when the page becomes visible, and on demand (a Request to follow);
// - the heartbeat when its 30 seconds are due (INTERVAL_MS), and at once
//   when the page becomes visible, comes back online, is shown again from
//   the back-forward cache or resumes, and after the switch changes;
// - the listing status when the presence starts, with the next tick after a
//   page opens, and after the switch changes.
// One call is in flight at a time: what falls due meanwhile joins the next
// call. A scheduled tick waits while a button of the page is busy with its
// own action (data-busy, the shared submit button), so it never queues
// ahead of the attorney's own press. A failed call leaves the last answers
// and reads as "unavailable" for the heartbeat.
type Due = {
  readonly heartbeat: boolean;
  readonly listing: boolean;
};

const YIELD_MS = 1000;

function busyWithOwnAction(): boolean {
  return document.querySelector("button[data-busy], form[data-busy]") !== null;
}

// DEV-001 performance pass: the attorney pages whose content follows the
// attorney's Requests and Consultations. When the presence poll sees the set
// of Requests awaiting the attorney change (a Request arrived or left), or
// the workspace stamp change (a payment, an accepted booking, a consultation
// lifecycle step or a time change), such a page asks for one fresh server
// render at once; the dashboard's and the Requests list's own timed refresh
// is a slow safety net, and the detail pages keep their own timers.
const FOLLOWING_PAGES: readonly string[] = [
  "/attorney/dashboard",
  "/attorney/requests",
  "/attorney/consultations",
];

function followsWorkspace(pathname: string): boolean {
  return FOLLOWING_PAGES.some(
    (page) => pathname === page || pathname.startsWith(`${page}/`),
  );
}

function incomingKey(view: IncomingView): string | null {
  return view.status === "ready"
    ? view.entries
        .map((entry) => entry.id)
        .sort()
        .join(",")
    : null;
}

function usePresence(watching: string | null) {
  const pathname = usePathname();
  const router = useRouter();
  const shownOn = useRef(pathname);
  shownOn.current = pathname;
  const lastIncoming = useRef<string | null>(null);
  const lastStamp = useRef<string | null>(null);
  const [incoming, setIncoming] = useState<IncomingView | null>(null);
  const [heartbeat, setHeartbeat] = useState<HeartbeatState | null>(null);
  const [listed, setListed] = useState<boolean | null>(null);
  // What is due for the next call, whether one is in flight, the time of the
  // last heartbeat asked, and whether the schedule stopped (a visitor the
  // workspace does not admit is not asked again on the schedule; a page
  // that wakes, or the attorney's own change, still asks once).
  const due = useRef<{ heartbeat: boolean; listing: boolean }>({
    heartbeat: true,
    listing: true,
  });
  const flying = useRef(false);
  const again = useRef(false);
  const lastBeat = useRef(0);
  const stopped = useRef(false);
  const watched = useRef(watching);
  watched.current = watching;
  const tick = useRef<(scheduled: boolean) => void>(() => {});
  tick.current = (scheduled: boolean) => {
    if (scheduled && stopped.current) {
      return;
    }
    if (flying.current) {
      again.current = true;
      return;
    }
    if (scheduled && busyWithOwnAction()) {
      window.setTimeout(() => tick.current(true), YIELD_MS);
      return;
    }
    const heartbeatDue =
      due.current.heartbeat || Date.now() - lastBeat.current >= INTERVAL_MS;
    const ask: Due & { readonly watching: string | null } = {
      heartbeat: heartbeatDue,
      listing: due.current.listing,
      watching: watched.current,
    };
    due.current = { heartbeat: false, listing: false };
    if (heartbeatDue) {
      lastBeat.current = Date.now();
    }
    flying.current = true;
    presenceTick(ask)
      .then((answer) => {
        const view = answer.status === "ready" ? answer.incoming : answer;
        setIncoming(view);
        // A change seen by this poll (never the first answer, never an
        // unreadable one) asks a following page for one fresh render.
        const key = incomingKey(view);
        const stamp = answer.status === "ready" ? answer.stamp : null;
        const changed =
          (key !== null &&
            lastIncoming.current !== null &&
            lastIncoming.current !== key) ||
          (stamp !== null &&
            lastStamp.current !== null &&
            lastStamp.current !== stamp);
        if (key !== null) {
          lastIncoming.current = key;
        }
        if (stamp !== null) {
          lastStamp.current = stamp;
        }
        if (changed && followsWorkspace(shownOn.current)) {
          router.refresh();
        }
        if (ask.heartbeat) {
          setHeartbeat(answer.status === "ready" ? answer.heartbeat : answer);
        }
        if (ask.listing) {
          const listing = answer.status === "ready" ? answer.listing : null;
          setListed(
            listing !== null && listing.status === "ready"
              ? listing.listed
              : null,
          );
        }
        stopped.current =
          view.status === "sign-in-required" ||
          view.status === "denied" ||
          view.status === "step-up-required";
      })
      .catch(() => {
        // The last answers stay until the next call.
        if (ask.heartbeat) {
          setHeartbeat(Object.freeze({ status: "unavailable" }));
        }
        if (ask.listing) {
          setListed(null);
        }
      })
      .finally(() => {
        flying.current = false;
        if (again.current) {
          again.current = false;
          tick.current(false);
        }
      });
  };
  useEffect(() => {
    tick.current(false);
    const timer = setInterval(() => tick.current(true), POLL_MS);
    const wake = () => {
      due.current = { ...due.current, heartbeat: true };
      tick.current(false);
    };
    document.addEventListener("visibilitychange", wake);
    document.addEventListener("resume", wake);
    window.addEventListener("online", wake);
    window.addEventListener("pageshow", wake);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
      document.removeEventListener("resume", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("pageshow", wake);
    };
  }, []);
  // A page that opens asks for the listing status with the next tick.
  const opened = useRef(pathname);
  useEffect(() => {
    if (opened.current !== pathname) {
      opened.current = pathname;
      due.current = { ...due.current, listing: true };
    }
  }, [pathname]);
  // A Request to follow is asked at once.
  const followed = useRef(watching);
  useEffect(() => {
    if (followed.current !== watching) {
      followed.current = watching;
      tick.current(false);
    }
  }, [watching]);
  const ask = useCallback((what: Partial<Due>) => {
    due.current = {
      heartbeat: due.current.heartbeat || what.heartbeat === true,
      listing: due.current.listing || what.listing === true,
    };
    tick.current(false);
  }, []);
  return { incoming, heartbeat, listed, ask } as const;
}

function TalkSwitch({
  on,
  approved,
  configured,
  listed,
  onChanged,
  onToggle,
}: {
  readonly on: boolean;
  readonly approved: boolean | null;
  readonly configured: boolean;
  readonly listed: boolean | null;
  readonly onChanged: () => void;
  readonly onToggle: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [refused, setRefused] = useState<string | null>(null);
  const blocked =
    approved === false
      ? "Available after your profile is approved"
      : listed === false && !on
        ? "Available once your profile is listed"
        : !configured && !on
          ? "Not configured for the platform yet"
          : null;
  const disabled =
    pending ||
    approved !== true ||
    (listed === false && !on) ||
    (!configured && !on);
  const toggle = () => {
    if (disabled) {
      return;
    }
    primeChime();
    onToggle();
    startTransition(async () => {
      const form = new FormData();
      form.set("instant", on ? "off" : "on");
      try {
        const state = await setInstantMode(INITIAL_SCHEDULE_STATE, form);
        setRefused(
          state.status === "outcome" &&
            (state.outcome === "instant_enabled" ||
              state.outcome === "instant_disabled" ||
              state.outcome === "instant_unchanged")
            ? null
            : "Talk Now could not be changed. Open Talk Now settings.",
        );
      } catch {
        setRefused("Talk Now could not be changed. Open Talk Now settings.");
      }
      onChanged();
    });
  };
  return (
    <span className="aw-talk-ctl">
      <button
        type="button"
        className={on ? "switch on" : "switch"}
        role="switch"
        aria-checked={on}
        aria-disabled={disabled}
        aria-label="Talk Now — urgent requests"
        title={blocked ?? undefined}
        onClick={toggle}
      ></button>
      {blocked === null && refused === null ? null : (
        <span className="xs subtle aw-talk-why" role="status">
          {refused ?? blocked}
          {refused === null && listed === false && !on && approved === true ? (
            <>
              {" "}
              {/* DEV-001 release 5 (pass 16e): what keeps the profile
                  unlisted is the Overview's listing card. */}
              <AppLink className="link" href="/attorney/dashboard#activation">
                See what’s missing
              </AppLink>
            </>
          ) : null}
        </span>
      )}
    </span>
  );
}

function ringStep(remaining: number, window: number): number {
  if (!Number.isFinite(remaining) || !Number.isFinite(window) || window <= 0) {
    return 0;
  }
  const share = Math.min(Math.max(remaining / window, 0), 1);
  return Math.round(share * RING_STEPS);
}

type AlertPhase =
  | { readonly kind: "open" }
  | { readonly kind: "confirm" }
  | { readonly kind: "sending"; readonly label: string }
  | { readonly kind: "accepted" }
  | { readonly kind: "declined" }
  | { readonly kind: "refused"; readonly text: string }
  // DEV-001 release 6 staging fixes (F13): the Request no longer waits for a
  // decision (the client withdrew it, it was decided elsewhere, or its time
  // to respond passed); nothing can be sent from the alert any more.
  | { readonly kind: "ended"; readonly text: string };

// The decision outcomes that say the Request no longer waits.
const ENDED_OUTCOMES: readonly string[] = Object.freeze([
  "expired",
  "withdrawn",
  "already_decided",
  "not_found",
]);
const LAPSED_TEXT = "The time to respond has passed. Nothing was sent.";

function decide(
  action: (
    previous: DecisionActionState,
    formData: FormData,
  ) => Promise<DecisionActionState>,
  requestId: string,
): Promise<DecisionActionState> {
  const form = new FormData();
  form.set("request", requestId);
  return action(INITIAL_DECISION_STATE, form);
}

function TalkAlert({
  entry,
  others,
  view,
  onWatch,
  onDone,
}: {
  readonly entry: IncomingEntry;
  readonly others: number;
  readonly view: IncomingView | null;
  readonly onWatch: (id: string | null) => void;
  readonly onDone: (id: string) => void;
}) {
  const router = useRouter();
  const now = useNow();
  const [phase, setPhase] = useState<AlertPhase>({ kind: "open" });
  const [minimized, setMinimized] = useState(false);
  const pathname = usePathname();
  const decideBy = entry.decideBy === null ? NaN : Date.parse(entry.decideBy);
  // DEV-001: the alert leaves when the attorney is in the consultation it led
  // to (it is mounted by the workspace layout, so it would otherwise stay in
  // the corner of every later page, the consultation room included).
  const inRoom =
    phase.kind === "accepted" &&
    view !== null &&
    view.status === "ready" &&
    view.watched?.id === entry.id &&
    view.watched.consultationId !== null &&
    pathname.startsWith(
      `/attorney/consultations/${view.watched.consultationId}`,
    );
  useEffect(() => {
    if (inRoom) {
      onDone(entry.id);
    }
  }, [inRoom, onDone, entry.id]);
  // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 7): the ring
  // spans from the instant the Request reached the attorney.
  const window = decideBy - Date.parse(entry.offeredAt);
  const remaining = now === null ? NaN : decideBy - now;
  const timer = Number.isFinite(remaining) ? remainingText(remaining) : "—";
  const watched =
    view !== null && view.status === "ready" && view.watched?.id === entry.id
      ? view.watched
      : null;
  const settle = (state: DecisionActionState, accepted: boolean) => {
    if (state.status === "outcome") {
      if (state.outcome === "request_accepted" && accepted) {
        setPhase({ kind: "accepted" });
        onWatch(entry.id);
        router.refresh();
        return;
      }
      if (state.outcome === "request_declined" && !accepted) {
        setPhase({ kind: "declined" });
        onWatch(entry.id);
        router.refresh();
        return;
      }
      if (ENDED_OUTCOMES.includes(state.outcome)) {
        setPhase({
          kind: "ended",
          text:
            decisionMessage(state)?.body ??
            "This request is no longer waiting for you.",
        });
        router.refresh();
        return;
      }
    }
    setPhase({
      kind: "refused",
      text:
        decisionMessage(state)?.body ??
        "Didn’t go through — nothing changed. Try again.",
    });
  };
  const run = (accepted: boolean) => {
    setPhase({
      kind: "sending",
      label: accepted ? "Accepting…" : "Declining…",
    });
    decide(accepted ? acceptRequestAction : declineRequestAction, entry.id)
      .then((state) => settle(state, accepted))
      .catch(() =>
        setPhase({
          kind: "refused",
          text: "Didn’t go through — nothing changed. Try again.",
        }),
      );
  };
  // F13: once the server's deadline has passed on this clock, the alert
  // offers no decision (the server would refuse it); a decision already on
  // its way keeps its own answer.
  const lapsed =
    Number.isFinite(remaining) &&
    remaining <= 0 &&
    (phase.kind === "open" ||
      phase.kind === "confirm" ||
      phase.kind === "refused");
  const ended: string | null =
    phase.kind === "ended" ? phase.text : lapsed ? LAPSED_TEXT : null;
  const closed =
    phase.kind === "accepted" || phase.kind === "declined" || ended !== null;
  const tone =
    phase.kind === "accepted"
      ? "ok"
      : phase.kind === "declined" || ended !== null
        ? "done"
        : remaining < 60000
          ? "low"
          : "";
  const title = `${modalityText(entry.modality)} · ${durationText(entry.durationMinutes)}`;
  if (minimized && !closed) {
    return (
      <button
        type="button"
        className={tone === "" ? "w-callmin" : `w-callmin ${tone}`}
        aria-label="Show the Talk Now request"
        onClick={() => setMinimized(false)}
      >
        <span className="dot pulse" aria-hidden="true"></span>
        <span className="xs b">Talk Now</span>
        <span className="timer">{timer}</span>
      </button>
    );
  }
  return (
    <aside
      className={tone === "" ? "w-call" : `w-call ${tone}`}
      role="region"
      aria-label="Talk Now request"
    >
      {phase.kind === "open" ? (
        <span className="sr" role="alert">
          {`Talk Now request: ${title}.`}
        </span>
      ) : null}
      <div className="w-callh">
        <span
          className="w-cring"
          data-step={
            ended !== null
              ? 0
              : closed
                ? RING_STEPS
                : ringStep(remaining, window)
          }
          aria-hidden="true"
        >
          <b className="timer">{ended !== null ? "—" : closed ? "✓" : timer}</b>
        </span>
        <div className="col grow aw-call-text">
          <span className="xs w-ck">
            {phase.kind === "accepted"
              ? "Accepted · Talk Now"
              : phase.kind === "declined"
                ? "Declined · Talk Now"
                : ended !== null
                  ? "No longer waiting · Talk Now"
                  : "Talk Now request"}
          </span>
          <b className="md ell">{title}</b>
          {entry.decideBy === null || closed ? null : (
            <span className="xs w-cs">
              Respond by <LocalTime at={entry.decideBy} style="time" />
            </span>
          )}
          {phase.kind === "accepted" ? (
            <span className="xs w-cs">
              The client is told you’re joining. Start the consultation now.
            </span>
          ) : null}
          {phase.kind === "declined" ? (
            <span className="xs w-cs">No booking was created.</span>
          ) : null}
          {ended === null ? null : (
            <span className="xs w-cs" role="status">
              {ended}
            </span>
          )}
          {others > 0 && !closed ? (
            <AppLink className="xs w-cs" href="/attorney/requests">
              {`${others} more waiting`}
            </AppLink>
          ) : null}
        </div>
        {closed ? null : (
          <button
            type="button"
            className="xbtn w-cmin"
            aria-label="Minimize — the request stays available"
            title="Minimize"
            onClick={() => setMinimized(true)}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M6 9l6 6 6-6" />
            </svg>
          </button>
        )}
      </div>
      {phase.kind === "refused" && ended === null ? (
        <p className="xs w-cerr" role="alert">
          {phase.text}
        </p>
      ) : null}
      {(phase.kind === "open" || phase.kind === "refused") && ended === null ? (
        <div className="w-cacts">
          <button
            type="button"
            className="btn btn-decline btn-sm"
            onClick={() => setPhase({ kind: "confirm" })}
          >
            Decline
          </button>
          <AppLink
            className="btn btn-line btn-sm"
            href={`/attorney/requests/${entry.id}`}
          >
            View details
          </AppLink>
          <span className="grow"></span>
          <button
            type="button"
            className="btn btn-ok btn-sm"
            onClick={() => run(true)}
          >
            Accept
          </button>
        </div>
      ) : null}
      {phase.kind === "confirm" && ended === null ? (
        <div className="w-cconf" role="group" aria-label="Confirm decline">
          <span className="sm">
            <b>Decline?</b> No booking is created.
          </span>
          <div className="row aw-call-confirm">
            <button
              type="button"
              className="btn btn-line btn-sm"
              onClick={() => setPhase({ kind: "open" })}
            >
              Keep it
            </button>
            <button
              type="button"
              className="btn btn-decline btn-sm"
              onClick={() => run(false)}
            >
              Decline request
            </button>
          </div>
        </div>
      ) : null}
      {phase.kind === "sending" ? (
        <div className="w-cacts" role="status">
          <span className="btn btn-line btn-sm" aria-disabled="true">
            <span className="w-spin" aria-hidden="true"></span>
            {phase.label}
          </span>
        </div>
      ) : null}
      {phase.kind === "accepted" ? (
        <div className="w-cacts">
          <AppLink
            className="btn btn-line btn-sm"
            href={`/attorney/requests/${entry.id}`}
          >
            Details
          </AppLink>
          <span className="grow"></span>
          {watched?.consultationId ? (
            <AppLink
              className="btn btn-ok btn-sm"
              href={`/attorney/consultations/${watched.consultationId}`}
            >
              Join
            </AppLink>
          ) : (
            <span
              className="btn btn-line btn-sm"
              aria-disabled="true"
              role="status"
            >
              <span className="w-spin" aria-hidden="true"></span>
              Setting up the room…
            </span>
          )}
        </div>
      ) : null}
      {phase.kind === "declined" || ended !== null ? (
        <div className="w-cacts">
          <span className="grow"></span>
          <button
            type="button"
            className="btn btn-line btn-sm"
            onClick={() => onDone(entry.id)}
          >
            Dismiss
          </button>
        </div>
      ) : null}
    </aside>
  );
}

export function AttorneyPresence() {
  const [watching, setWatching] = useState<string | null>(null);
  const { incoming, heartbeat, listed, ask } = usePresence(watching);
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  // The Request the alert is showing, kept while it is decided there.
  const [held, setHeld] = useState<IncomingEntry | null>(null);
  const router = useRouter();
  const switchSlot = useSlot(SWITCH_SLOT);
  const checkSlot = useSlot(CHECK_SLOT);
  const countSlot = useSlot(COUNT_SLOT);
  const instant =
    heartbeat !== null && heartbeat.status === "observed"
      ? heartbeat.instant
      : null;
  const ready = incoming !== null && incoming.status === "ready";
  const approved = ready ? incoming.stage === "approved" : null;
  const urgent = ready
    ? incoming.entries
        .filter(
          (entry) => entry.path === "instant" && !dismissed.includes(entry.id),
        )
        .sort(
          (a, b) =>
            Date.parse(a.decideBy ?? a.createdAt) -
            Date.parse(b.decideBy ?? b.createdAt),
        )
    : [];
  const showing =
    held !== null && !dismissed.includes(held.id) ? held : (urgent[0] ?? null);
  // DEV-001 pass 5: the Talk Now Requests this tab has already seen, the one
  // the background alert names, and whether Instant mode lapsed without the
  // attorney turning it off.
  const [seen, setSeen] = useState<readonly string[]>([]);
  const [alerting, setAlerting] = useState<string | null>(null);
  const [lapsed, setLapsed] = useState(false);
  const last = useRef<{
    on: boolean;
    expiresAt: string | null;
    missed: boolean;
    // DEV-001 release 6 staging fixes (P4 4.9): paused by the server's
    // derived Talk Now state while on.
    paused: boolean;
  }>({ on: false, expiresAt: null, missed: false, paused: false });
  const toggling = useRef<"no" | "sent" | "settling">("no");
  // DEV-001 release 6 staging fixes (F6): the background alert names the
  // deadline in the attorney's preferred time zone.
  const viewerZone = useViewerZone();
  useEffect(() => {
    if (!ready) {
      return;
    }
    const fresh = newInstantEntries(incoming.entries, seen);
    if (fresh.length > 0) {
      setSeen((list) => [...list, ...fresh.map((entry) => entry.id)]);
      const first = [...fresh].sort(
        (a, b) =>
          Date.parse(a.decideBy ?? a.createdAt) -
          Date.parse(b.decideBy ?? b.createdAt),
      )[0];
      alertTalkNow(first, (path) => router.push(path), viewerZone);
      setAlerting(first.id);
    } else if (
      alerting !== null &&
      !incoming.entries.some((entry) => entry.id === alerting)
    ) {
      // Decided elsewhere or past its deadline: the title is restored.
      restoreTitle();
      closeTalkNowNotices();
      setAlerting(null);
    }
  }, [ready, incoming, seen, alerting, router, viewerZone]);
  useEffect(() => {
    if (heartbeat === null) {
      return;
    }
    if (heartbeat.status !== "observed") {
      if (heartbeat.status === "unavailable") {
        last.current = { ...last.current, missed: true };
      }
      return;
    }
    const on = heartbeat.instant?.on ?? false;
    const previous = last.current;
    if (on) {
      setLapsed(false);
    } else if (previous.on && toggling.current === "no") {
      // On before, off now, not turned off here: lapsed when a server check
      // failed in between or the last deadline the server gave has passed.
      const expired =
        previous.expiresAt !== null &&
        Date.parse(previous.expiresAt) <= Date.now();
      if (previous.missed || expired) {
        setLapsed(true);
        showTitleAlert("off");
      }
    }
    if (toggling.current === "settling") {
      toggling.current = "no";
      setLapsed(false);
    }
    // DEV-001 release 6 staging fixes (P4 4.9): a hidden tab's title says
    // when Talk Now becomes paused, and stops saying so once it is not.
    const paused = talkNowPaused(on, heartbeat.instant?.state ?? null);
    if (paused && !previous.paused) {
      showTitleAlert("paused");
    } else if (!paused && previous.paused) {
      clearTitleAlert("paused");
    }
    last.current = {
      on,
      expiresAt: heartbeat.instant?.expiresAt ?? null,
      missed: false,
      paused,
    };
  }, [heartbeat]);
  useEffect(() => {
    // The chime's audio may start only from a gesture in the workspace.
    const prime = () => primeChime();
    const visible = () => {
      if (document.visibilityState === "visible") {
        restoreTitle();
        closeTalkNowNotices();
      }
    };
    document.addEventListener("pointerdown", prime, { once: true });
    document.addEventListener("visibilitychange", visible);
    return () => {
      document.removeEventListener("pointerdown", prime);
      document.removeEventListener("visibilitychange", visible);
      restoreTitle();
      closeTalkNowNotices();
    };
  }, []);
  useEffect(() => {
    if (held === null && urgent[0] !== undefined) {
      setHeld(urgent[0]);
    }
    if (
      held !== null &&
      watching !== held.id &&
      ready &&
      !incoming.entries.some((entry) => entry.id === held.id)
    ) {
      // Decided elsewhere or past its deadline: the alert closes.
      setHeld(null);
    }
  }, [held, urgent, watching, ready, incoming]);
  const check = describeHeartbeat(heartbeat, lapsed, viewerZone);
  return (
    <>
      {switchSlot === null || heartbeat === null
        ? null
        : createPortal(
            <TalkSwitch
              on={instant?.on ?? false}
              approved={approved}
              configured={instant?.configured ?? false}
              listed={listed}
              onToggle={() => {
                toggling.current = "sent";
              }}
              onChanged={() => {
                toggling.current = "settling";
                ask({ heartbeat: true, listing: true });
                router.refresh();
              }}
            />,
            switchSlot,
          )}
      {countSlot === null || !ready || incoming.entries.length === 0
        ? null
        : createPortal(
            <b
              className="w-ct"
              aria-label={`${incoming.entries.length} waiting`}
            >
              {incoming.entries.length}
            </b>,
            countSlot,
          )}
      {checkSlot === null || check === null
        ? null
        : createPortal(
            <p className="xs muted aw-talk-line" role="status">
              {check.text}{" "}
              {check.signIn ? (
                <AppLink
                  className="link"
                  href="/sign-in?continuation=%2Fattorney%2Fschedule"
                >
                  Sign in again
                </AppLink>
              ) : null}
            </p>,
            checkSlot,
          )}
      {showing === null ? null : (
        <div className="rzw W aw aw-presence">
          <TalkAlert
            key={showing.id}
            entry={showing}
            others={Math.max(urgent.length - 1, 0)}
            view={incoming}
            onWatch={(id) => {
              restoreTitle();
              closeTalkNowNotices();
              // The Request to follow is asked at once (usePresence).
              setWatching(id);
            }}
            onDone={(id) => {
              restoreTitle();
              closeTalkNowNotices();
              setDismissed((list) => [...list, id]);
              setHeld(null);
              setWatching(null);
            }}
          />
        </div>
      )}
    </>
  );
}
