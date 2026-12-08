// DEV-001 release 6 staging fixes, phase P2: the reference consultation
// timing's words (the reference prototype's jwFor, rv and End copy,
// MAIN:3846-3918 and 4789-4905; P2 spec section 4.3).
//
// Display only. Every instant is the server's stored one; a time is kept as
// a token ({ at }) so the page renders it in the viewer's own zone with the
// zone's abbreviation (LocalTime "time"), and a test renders it in a named
// zone. Nothing here decides a deadline or a transition.

import {
  endFactsOf,
  type StaffTimeline,
  type TimelineEntry,
  joinWindowOf,
  minutesLeft,
  roomStageOf,
  type EndReason,
  type JoinWindow,
  type JoinWindowKind,
  type RoomPhase,
  type TimingActionState,
  type TimingCommand,
  type TimingView,
} from "../application/consultation-timing.ts";
import type { Message } from "./completion-labels.ts";

// ---------------------------------------------------------------------------
// Rich text: words and time tokens
// ---------------------------------------------------------------------------

export type TimeToken = { readonly at: number };
export type RichPart = string | TimeToken;
export type Rich = readonly RichPart[];

const EMPTY: Rich = Object.freeze([]);

// Joins words and time tokens, merging adjacent words; a missing time is
// left out.
export function rich(...parts: readonly (RichPart | null)[]): Rich {
  const out: RichPart[] = [];
  for (const part of parts) {
    if (part === null || part === "") {
      continue;
    }
    const last = out.at(-1);
    if (typeof part === "string" && typeof last === "string") {
      out[out.length - 1] = last + part;
    } else {
      out.push(part);
    }
  }
  return Object.freeze(out);
}

const at = (instant: number | null): TimeToken | null =>
  instant === null ? null : Object.freeze({ at: instant });

export const isEmpty = (text: Rich) => text.length === 0;

// The text with every time token formatted.
export function richText(text: Rich, format: (at: number) => string): string {
  return text
    .map((part) => (typeof part === "string" ? part : format(part.at)))
    .join("");
}

// A time in the named zone, with the zone's abbreviation ("10:05 AM MST";
// LocalTime's "time" style).
export function zoneTimeFormat(timeZone: string): (at: number) => string {
  const format = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone,
  });
  return (instant: number) => format.format(instant);
}

// M:SS, or H:MM:SS for a long window (the reference's jwMM).
export function clockText(seconds: number): string {
  const x = Math.max(0, Math.round(seconds));
  const h = Math.floor(x / 3600);
  const m = Math.floor((x % 3600) / 60);
  const s = String(x % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

const minutesText = (n: number) => (n === 1 ? "1 minute" : `${n} minutes`);
const minutesLeftLine = (n: number) => `${minutesText(n)} left.`;

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

export type TimingNames = {
  // The attorney's presentable name (the whole display name), or null.
  readonly attorney: string | null;
  // The client's presentable name, or null (the attorney's workspace shows
  // none).
  readonly client: string | null;
};

const attorneyName = (names: TimingNames, start: boolean) =>
  names.attorney ?? (start ? "Your attorney" : "your attorney");
const clientName = (names: TimingNames, start: boolean) =>
  names.client ?? (start ? "The client" : "the client");

// ---------------------------------------------------------------------------
// The deadline panel (the reference's jwFor)
// ---------------------------------------------------------------------------

export type PanelAction = {
  readonly key: "keep" | "opts" | "stop";
  readonly label: string;
};

export type DeadlinePanelCopy = {
  readonly kind: JoinWindowKind;
  // Seconds left until the window's deadline, or null.
  readonly left: number | null;
  readonly from: number | null;
  readonly until: number | null;
  readonly title: Rich;
  readonly countdownLabel: string;
  readonly sub: Rich;
  readonly flag: Rich;
  readonly warn: string;
  readonly tone: "info" | "late" | "act";
  // The short lines for cards, lists and notifications.
  readonly t: Rich;
  readonly s: Rich;
  readonly acts: readonly PanelAction[];
  readonly opts: readonly { readonly h: Rich; readonly d: Rich }[];
  readonly optActs: readonly PanelAction[];
};

export const JOIN_WARNING_60 = "1 minute left to join.";
export const JOIN_WARNING_30 = "30 seconds left to join — join now.";
const JW =
  " so your consultation can begin as soon as both participants are ready.";

// The join warning, only when the window began above its threshold (C-4a,
// C-4b).
export function joinWarning(left: number | null, span: number): string {
  if (left === null) {
    return "";
  }
  if (left <= 30 && span > 30) {
    return JOIN_WARNING_30;
  }
  return left <= 60 && span > 60 ? JOIN_WARNING_60 : "";
}

export function deadlinePanelOf(
  w: JoinWindow | null,
  view: TimingView,
  now: number,
  names: TimingNames,
): DeadlinePanelCopy | null {
  if (w === null) {
    return null;
  }
  const isAttorney = view.viewer_role === "attorney";
  const A = attorneyName(names, true);
  const a = attorneyName(names, false);
  const C = clientName(names, true);
  const c = clientName(names, false);
  const L = view.duration_minutes ?? 0;
  const clientIn = view.client_presence === "confirmed";
  const attorneyIn = view.attorney_presence === "confirmed";
  const left = w.until === null ? null : Math.max(0, (w.until - now) / 1000);
  const leftL = left === null ? "" : clockText(left);
  const until = at(w.until);
  const span =
    w.until !== null && w.from !== null ? (w.until - w.from) / 1000 : 0;
  const warn = joinWarning(left, span);
  const base = {
    kind: w.kind,
    left,
    from: w.from,
    until: w.until,
    title: EMPTY,
    countdownLabel: "",
    sub: EMPTY,
    flag: EMPTY,
    warn: "",
    tone: "info" as DeadlinePanelCopy["tone"],
    t: EMPTY,
    s: EMPTY,
    acts: [] as readonly PanelAction[],
    opts: [] as readonly { readonly h: Rich; readonly d: Rich }[],
    optActs: [] as readonly PanelAction[],
  };
  const done = (fields: Partial<DeadlinePanelCopy>): DeadlinePanelCopy =>
    Object.freeze({ ...base, ...fields });
  const flagAuto = rich(
    "If the consultation hasn’t started by ",
    at(w.caseAt),
    ", Rosuno will flag it for review automatically.",
  );
  const optionActs: readonly PanelAction[] = Object.freeze([
    { key: "keep", label: "Keep waiting" },
    { key: "opts", label: "View options" },
  ]);
  switch (w.kind) {
    case "confirming":
      return isAttorney
        ? done({
            t: rich("Accepted — confirming the client’s payment"),
            s: rich(
              "Your 2-minute joining window starts as soon as the room is ready.",
            ),
          })
        : done({ t: rich("Accepted — confirming your consultation…") });
    case "join":
      if (isAttorney) {
        return done({
          title: rich(
            clientIn ? "Your client is waiting" : "Join your consultation",
          ),
          countdownLabel: "Time remaining to join",
          sub: rich(
            "Please join before ",
            until,
            " to start your consultation.",
          ),
          flag: rich(
            "Late arrival is possible until ",
            at(w.lateUntil),
            ". After that, this consultation can’t go ahead and Rosuno flags it for review automatically.",
          ),
          warn,
          tone: clientIn ? "act" : "info",
          t: rich("Join by ", until, ` · ${leftL} left`),
          s: rich(
            "Your 2-minute joining window. Late arrival is possible until ",
            at(w.lateUntil),
            ".",
          ),
        });
      }
      if (clientIn && !attorneyIn) {
        return done({
          title: rich(`You’re ready. Waiting for ${a}.`),
          countdownLabel: "Joining window",
          sub: rich(`Your ${L} minutes start when ${a} joins.`),
          flag: rich(
            `${A} can still join after that, until `,
            at(w.lateUntil),
            ".",
          ),
          t: rich(`Waiting for ${a} to join`),
          s: rich(`Your ${L} minutes start when ${a} joins.`),
        });
      }
      return done({
        title: rich(attorneyIn ? `${A} is here` : "Join your consultation"),
        countdownLabel: "Time remaining to join",
        sub: rich("Join by ", until, JW),
        warn,
        t: rich(`${A} accepted — join now.`),
        s: rich(`Time remaining to join: ${leftL} (until `, until, ")."),
      });
    case "att_late":
      if (!w.scheduled) {
        if (isAttorney) {
          return done({
            title: rich(
              clientIn ? "Your client is waiting" : "You’re running late",
            ),
            countdownLabel: "Time remaining",
            sub: rich(
              "Please join before ",
              until,
              " to start your consultation.",
            ),
            flag: rich(
              "If you don’t join by ",
              until,
              ", this consultation won’t go ahead and Rosuno will flag it for review automatically.",
            ),
            tone: "late",
            t: rich("You’re late · join by ", until),
            s: rich(
              `${leftL} left. After that, this consultation can’t go ahead.`,
            ),
          });
        }
        return done({
          title: rich(`${A} is running late`),
          countdownLabel: "Time remaining to join",
          sub: rich(
            "You can continue waiting until ",
            until,
            " or view your available options.",
            clientIn ? ` Your ${L} minutes start when ${a} joins.` : null,
          ),
          flag: rich(
            `If ${a} doesn’t join by `,
            until,
            ", this consultation won’t go ahead and Rosuno will flag it for review automatically.",
          ),
          tone: "late",
          t: rich(`${A} is running late.`),
          s: rich(`${A} can still join until `, until, ` (${leftL} left).`),
          acts: optionActs,
          opts: [
            {
              h: rich("Keep waiting"),
              d: rich(
                `${A} can still join until `,
                until,
                ". Stay on this page or in the waiting room.",
              ),
            },
            {
              h: rich("Leave and come back"),
              d: rich(
                "You can leave this page and return any time before ",
                until,
                ". The deadline stays the same.",
              ),
            },
            {
              h: rich(`If ${a} doesn’t join in time`),
              d: rich(
                "This consultation won’t go ahead. Rosuno flags it for review automatically and shows your next steps, such as finding another attorney. We’ll review your payment and let you know.",
              ),
            },
          ],
        });
      }
      if (isAttorney) {
        return done({
          title: rich(
            clientIn ? "Your client is waiting" : "You’re running late",
          ),
          countdownLabel: "Time remaining",
          sub: rich(
            "Please join before ",
            until,
            ` to start the full ${L} minutes automatically.`,
          ),
          flag: rich(
            w.caseAt !== null && w.until !== null && w.caseAt > w.until
              ? `After that, ${c} decides whether to start late. `
              : null,
            ...flagAuto,
          ),
          tone: "late",
          t: rich("You’re late · join by ", until),
          s: rich(
            `${leftL} left to start the full ${L} minutes automatically.`,
          ),
        });
      }
      return done({
        title: rich(`${A} is running late`),
        countdownLabel: "Time remaining to join",
        sub: rich(
          `If ${a} joins by `,
          until,
          `, your full ${L} minutes start automatically. You can continue waiting or view your available options.`,
        ),
        flag: flagAuto,
        tone: "late",
        t: rich(`${A} is running late.`),
        s: rich(
          `If ${a} joins by `,
          until,
          `, your full ${L} minutes start automatically.`,
        ),
        acts: optionActs,
        opts: [
          {
            h: rich("Keep waiting"),
            d: rich(
              `If ${a} joins by `,
              until,
              `, your full ${L} minutes start automatically.`,
            ),
          },
          ...(w.caseAt !== null && w.until !== null && w.caseAt > w.until
            ? [
                {
                  h: rich(`If ${a} joins later`),
                  d: rich(
                    `You choose whether to start your full ${L} minutes, until `,
                    at(w.caseAt),
                    ".",
                  ),
                },
              ]
            : []),
          {
            h: rich("If the consultation hasn’t started by ", at(w.caseAt)),
            d: rich(
              "Rosuno flags it for review automatically and shows your options: pick a new time, find another attorney or request a refund review.",
            ),
          },
        ],
      });
    case "att_late_full":
      if (isAttorney) {
        return done({
          title: rich(
            clientIn ? "Your client is waiting" : "You’re running late",
          ),
          countdownLabel: "Time remaining",
          sub: rich(
            "Join before ",
            until,
            `. ${C} can then choose to start the full ${L} minutes.`,
          ),
          flag: flagAuto,
          tone: "late",
          t: rich("You’re late · join by ", until),
          s: rich(`${C} can then choose to start the full ${L} minutes.`),
        });
      }
      return done({
        title: rich(`${A} hasn’t joined`),
        countdownLabel: "Time remaining for a full start",
        sub: rich(
          "You don’t need to keep waiting. A full start is still possible until ",
          until,
          ".",
        ),
        flag: flagAuto,
        tone: "late",
        t: rich(`${A} hasn’t joined.`),
        s: rich("A full start is still possible until ", until, "."),
        acts: optionActs,
        opts: [
          {
            h: rich("Keep waiting"),
            d: rich(
              "A full start is still possible until ",
              until,
              ` if ${a} joins.`,
            ),
          },
          {
            h: rich("Stop waiting now"),
            d: rich(
              "See your options now: pick a new time, find another attorney or request a refund review. Rosuno flags the consultation for review.",
            ),
          },
        ],
        optActs: [{ key: "stop", label: "Stop waiting and see options" }],
      });
    case "start_now": {
      if (isAttorney) {
        return done({
          title: rich(`Waiting for ${c}`),
          countdownLabel: `Time remaining for ${c} to start`,
          sub: clientIn
            ? rich(`${C} can choose to start now.`)
            : rich(
                `${C} isn’t connected; they can start if they return before `,
                until,
                ".",
              ),
          flag: flagAuto,
          t: rich(`Waiting for ${c} to start`),
          s: rich(`${C} can start until `, until, "."),
        });
      }
      const late = lateMinutes(view, now);
      return done({
        title: rich(`${A} has joined, ${late} min late`),
        countdownLabel: "Time remaining to start",
        sub: rich(
          `Start your full ${L} minutes now (ends `,
          at(now + L * 60_000),
          ")?",
        ),
        flag: flagAuto,
        tone: "act",
        t: rich(`${A} has joined.`),
        s: rich(`Start your full ${L} minutes by `, until, "."),
      });
    }
    case "client_join":
      if (isAttorney) {
        return done({
          title: rich(`You’re ready. Waiting for ${c}.`),
          countdownLabel: `Time remaining for ${c} to join`,
          sub: w.short
            ? rich(
                `Shorter than usual so the full ${L} minutes still fit before your next commitment.`,
              )
            : rich(`${C} can join until `, until, "."),
          flag: rich(
            `If ${c} hasn’t joined by then, your ${L} minutes start at `,
            until,
            ` and ${c} can still join until `,
            at(w.joinBy),
            ".",
          ),
          t: rich(`Ready · ${c} can join until `, until),
          s: rich(`${leftL} left.`),
        });
      }
      return done({
        title: rich(w.second ? `${A} has joined` : `${A} is here`),
        countdownLabel: "Time remaining to join",
        sub: rich(
          "Join by ",
          until,
          JW,
          w.short
            ? " The time is shorter so your consultation can still finish on time."
            : null,
        ),
        flag: rich(
          "At ",
          until,
          ` your ${L} minutes start, even if you haven’t joined. You can still join until `,
          at(w.joinBy),
          ".",
        ),
        warn,
        tone: "act",
        t: rich(`${A} is ready — join now.`),
        s: rich(`Time remaining to join: ${leftL} (until `, until, ")."),
      });
    case "client_late": {
      if (isAttorney) {
        const recorded = w.recAt !== null && now >= w.recAt;
        return done({
          title: rich(`${C} hasn’t joined yet`),
          countdownLabel: `Time remaining for ${c} to join`,
          sub: w.scheduled
            ? rich(
                recorded ? `${C} hasn’t joined — recorded. ` : null,
                "Please stay until ",
                until,
                ".",
              )
            : rich(`${C} can join until `, until, "."),
          flag: rich(
            `If ${c} doesn’t join by `,
            until,
            ", Rosuno will flag this consultation for review automatically and you won’t need to stay.",
          ),
          t: rich(`Ready · ${c} can join until `, until),
          s: rich(`${leftL} left.`),
        });
      }
      const minutes =
        view.fixed_end_at === null ? null : minutesLeft(view.fixed_end_at, now);
      return done({
        title: rich("Your consultation has started"),
        countdownLabel: "Time remaining to join",
        sub: rich(
          "Your consultation started at ",
          at(view.paid_start_at),
          ". Join now — your time is running.",
          minutes === null
            ? null
            : ` ${minutesText(minutes)} of your consultation left.`,
        ),
        flag: rich(
          "If you don’t join by ",
          until,
          ", you won’t be able to join and Rosuno will flag this consultation for review.",
        ),
        tone: "late",
        t: rich("Your consultation has started — join now."),
        s: rich("You can join until ", until, ` (${leftL} left).`),
      });
    }
  }
}

// How late the attorney arrived after the scheduled start, in whole minutes.
function lateMinutes(view: TimingView, now: number): number {
  const start = view.scheduled_start_at ?? now;
  return Math.max(
    0,
    Math.floor(((view.attorney_arrived_at ?? now) - start) / 60_000),
  );
}

// ---------------------------------------------------------------------------
// The room stage copy (the reference's rv)
// ---------------------------------------------------------------------------

export type StageAction = {
  readonly key:
    | "find"
    | "pick"
    | "refund"
    | "tell"
    | "rejoin"
    | "report"
    | "start"
    | "stop";
  readonly label: string;
  readonly primary: boolean;
};

export type EndFact = { readonly term: string; readonly value: Rich };

export type RoomCopy = {
  readonly phase: RoomPhase;
  readonly title: Rich;
  readonly sub: Rich;
  readonly line: Rich;
  readonly note: Rich;
  readonly flag: string;
  readonly stepsLabel: string;
  readonly acts: readonly StageAction[];
  readonly preLine: Rich;
  readonly preWarn: string;
  readonly panel: DeadlinePanelCopy | null;
  readonly endedLine: Rich;
  readonly endChip: string;
  readonly endFacts: readonly EndFact[];
  readonly endNote: string;
  readonly joinable: boolean;
  readonly canEnd: boolean;
  readonly live: boolean;
};

export const END_REASON_LABELS: Readonly<Record<EndReason, string>> =
  Object.freeze({
    answered: "Client’s questions answered",
    asked: "Client asked to end",
    technical: "Technical problem",
    other: "Other",
  });

export const FLAGGED_LINE = "Rosuno has flagged this consultation for review.";
// The session ended without the client's first join: the Consultation stays
// with Rosuno staff (the end_early session_ended message's words).
export const STAFF_REVIEW_LINE = "Rosuno staff review what happens next.";
export const PAYMENT_REVIEW_LINE =
  "We’ll review your payment and let you know.";
export const REFUND_RECORDED_LINE =
  "We’ve recorded your request for a refund review. We’ll let you know what happens next.";

export type RoomContext = {
  readonly names: TimingNames;
  // The modality ("video" or "audio") for the End facts.
  readonly modality: string;
  // The client's payment state (a refund review is offered only for a live
  // payment: captured, or authorized on the scheduled path), or null.
  readonly paymentState: string | null;
};

export function roomCopyOf(
  view: TimingView,
  now: number,
  context: RoomContext,
): RoomCopy {
  const { names } = context;
  const isAttorney = view.viewer_role === "attorney";
  const stage = roomStageOf(view, now);
  const A = attorneyName(names, true);
  const a = attorneyName(names, false);
  const C = clientName(names, true);
  const c = clientName(names, false);
  const L = view.duration_minutes ?? 0;
  const flagged = view.flagged_for_review === true;
  const minutes =
    view.fixed_end_at === null ? null : minutesLeft(view.fixed_end_at, now);
  const panel = deadlinePanelOf(joinWindowOf(view, now), view, now, names);
  const acts: StageAction[] = [];
  const act = (key: StageAction["key"], label: string, primary = false) =>
    acts.push({ key, label, primary });
  const copy = {
    phase: stage.phase,
    title: EMPTY,
    sub: EMPTY,
    line: EMPTY,
    note: EMPTY,
    flag: "",
    stepsLabel: "",
    acts: acts as readonly StageAction[],
    preLine: EMPTY,
    preWarn: "",
    panel: null as DeadlinePanelCopy | null,
    endedLine: EMPTY,
    endChip: "",
    endFacts: [] as readonly EndFact[],
    endNote: "",
    joinable: stage.joinable,
    canEnd: stage.canEnd,
    live: stage.live,
  };
  const done = (fields: Partial<RoomCopy>): RoomCopy =>
    Object.freeze({ ...copy, ...fields, acts: Object.freeze([...acts]) });
  const refundOffered =
    context.paymentState === "captured" ||
    (view.request_path === "scheduled" &&
      context.paymentState === "authorized");
  switch (stage.phase) {
    case "cant": {
      const reason = view.opportunity_end_reason;
      let titleRich: Rich = rich(
        reason === "verification_timeout"
          ? "We couldn’t confirm your consultation yet."
          : "We couldn’t get your consultation ready in time, so it won’t go ahead.",
      );
      if (reason === "arrival_deadline" && view.arrival_deadline_at !== null) {
        titleRich = isAttorney
          ? rich(
              "You didn’t join by ",
              at(view.arrival_deadline_at),
              ", so this consultation won’t go ahead.",
            )
          : rich("Your attorney didn’t join in time.");
      }
      if (isAttorney) {
        return done({
          title: titleRich,
          flag: flagged ? "Rosuno has flagged it for review." : "",
        });
      }
      act("find", "Find another attorney");
      let note: Rich = EMPTY;
      if (context.paymentState === "captured") {
        if (view.refund_review_requested === true) {
          note = rich(REFUND_RECORDED_LINE);
        } else {
          act("refund", "Request a refund review");
        }
      }
      return done({
        title: titleRich,
        flag: flagged ? FLAGGED_LINE : "",
        stepsLabel: "Your next steps",
        sub: rich(PAYMENT_REVIEW_LINE),
        note,
      });
    }
    case "ended":
      return done(endedCopy(view, now, context));
    case "released":
      return done({
        title: rich("Couldn’t start in full"),
        sub: rich(
          "The client was offered other options; you don’t need to stay.",
        ),
        flag: flagged ? FLAGGED_LINE : "",
      });
    case "recovery": {
      act("pick", "Pick a new time");
      act("find", "Find another attorney");
      let note: Rich = EMPTY;
      if (view.refund_review_requested === true) {
        note = rich(REFUND_RECORDED_LINE);
      } else if (refundOffered) {
        act("refund", "Request a refund review");
      }
      const never = view.attorney_ever_present !== true;
      return done({
        title: never
          ? rich("Your attorney didn’t join in time.")
          : rich(
              `${A} can’t start your full ${L} minutes now. Choose what happens next.`,
            ),
        sub: never
          ? rich("Choose what happens next.", ` ${PAYMENT_REVIEW_LINE}`)
          : rich(PAYMENT_REVIEW_LINE),
        flag: flagged ? FLAGGED_LINE : "",
        stepsLabel: "Your next steps",
        note,
      });
    }
    case "cutoff":
      act("tell", "Tell us what happened", true);
      return done({
        title: rich(
          "The time to join has passed. Had a technical problem? Tell us what happened.",
        ),
        flag: flagged ? FLAGGED_LINE : "",
      });
    case "not_open":
      return done({
        preLine: rich("Join opens at ", at(view.opens_at), "."),
      });
    case "check":
    case "away":
      return done(checkCopy(view, now, stage.phase, names, panel, act));
    case "waiting":
      return done(waitingCopy(view, now, names, panel, act));
    case "live": {
      let line: Rich;
      if (isAttorney && view.client_first_joined_at === null) {
        if (panel !== null && !isEmpty(panel.title)) {
          return done({ panel, line: EMPTY });
        }
        line = cutoffPassed(view, now)
          ? flagged
            ? rich(
                `${C} didn’t join in time. Rosuno has flagged this consultation for review — you don’t need to stay.`,
              )
            : rich("You don’t need to stay.")
          : rich(
              `Ready · ${c} can join until `,
              at(view.first_join_cutoff_at),
              ".",
            );
      } else if (
        view.paid_start_at !== null &&
        now - view.paid_start_at < 60_000 &&
        (isAttorney
          ? view.request_path === "scheduled" && view.start_kind === "on_time"
          : view.client_first_joined_at === view.paid_start_at)
      ) {
        line = isAttorney
          ? rich(
              `Starting now; full ${L} minutes end at `,
              at(view.fixed_end_at),
              ".",
            )
          : rich(`${A} is here — your ${L} minutes start now.`);
      } else {
        line = rich(minutesLeftLine(minutes ?? 0));
      }
      return done({ line });
    }
  }
}

const cutoffPassed = (view: TimingView, now: number) =>
  view.first_join_cutoff_at !== null &&
  view.client_first_joined_at === null &&
  now >= view.first_join_cutoff_at;

// The client's absence report (F5): from report_from_at, the button until
// it is used, then the thanks line. Returns the note ("" while the button is
// offered or before report_from_at).
function absenceReportNote(
  view: TimingView,
  now: number,
  a: string,
  act: (key: StageAction["key"], label: string, primary?: boolean) => void,
): Rich {
  if (view.report_from_at === null || now < view.report_from_at) {
    return EMPTY;
  }
  if (view.absence_reported_at !== null) {
    return rich(
      `Thanks — we’ve noted that ${a} hasn’t joined. If ${a} joins before `,
      at(view.auto_start_until_at),
      " and the full time still fits, your consultation starts automatically.",
    );
  }
  act("report", "Report that they haven’t joined");
  return EMPTY;
}

function checkCopy(
  view: TimingView,
  now: number,
  phase: "check" | "away",
  names: TimingNames,
  panel: DeadlinePanelCopy | null,
  act: (key: StageAction["key"], label: string, primary?: boolean) => void,
): Partial<RoomCopy> {
  const isAttorney = view.viewer_role === "attorney";
  const A = attorneyName(names, true);
  const C = clientName(names, true);
  const L = view.duration_minutes ?? 0;
  const minutes =
    view.fixed_end_at === null ? 0 : minutesLeft(view.fixed_end_at, now);
  const attorneyIn = view.attorney_presence === "confirmed";
  const clientIn = view.client_presence === "confirmed";
  if (phase === "away") {
    act("rejoin", "Rejoin", true);
    return {
      line: isAttorney
        ? rich(minutesLeftLine(minutes))
        : rich(
            `You’ve left the consultation. It’s still running — ${minutesText(minutes)} left.`,
          ),
    };
  }
  if (panel !== null && !isEmpty(panel.title)) {
    // The scheduled att_late panel offers the client's absence report from
    // report_from_at whether or not the client has joined (F5; the command
    // does not require the client's presence).
    const note =
      !isAttorney &&
      view.request_path === "scheduled" &&
      panel.kind === "att_late" &&
      !attorneyIn
        ? absenceReportNote(view, now, attorneyName(names, false), act)
        : EMPTY;
    return isEmpty(note) ? { panel } : { panel, note };
  }
  const live = view.paid_start_at !== null && now >= view.paid_start_at;
  let preLine: Rich = EMPTY;
  let preWarn = "";
  if (!isAttorney && live && view.client_first_joined_at === null) {
    preLine = rich(
      "Your consultation started at ",
      at(view.paid_start_at),
      ` — join now, ${minutesLeftLine(minutes)}`,
    );
  } else if (view.request_path === "instant" && !live) {
    if (view.joinable_at === null) {
      preLine = panel === null ? EMPTY : panel.t;
      if (isEmpty(preLine)) {
        preLine = isAttorney
          ? rich("Accepted — confirming the client’s payment")
          : rich("Accepted — confirming your consultation…");
      }
    } else if (view.readiness_at === null && view.grace_end_at !== null) {
      const here = (isAttorney ? clientIn : attorneyIn)
        ? `${isAttorney ? C : A} is here. `
        : "";
      if (now < view.grace_end_at) {
        const left = (view.grace_end_at - now) / 1000;
        preLine = rich(
          here,
          `Join within ${clockText(left)}`,
          isAttorney ? "." : JW,
        );
        preWarn = joinWarning(
          left,
          (view.grace_end_at - view.joinable_at) / 1000,
        );
      } else {
        preLine = isAttorney
          ? rich(
              here,
              "Join by ",
              at(view.arrival_deadline_at),
              ", or this consultation can’t go ahead.",
            )
          : rich(
              here,
              `${A} can still join until `,
              at(view.arrival_deadline_at),
              ". If not, this consultation won’t go ahead and we’ll show your options.",
            );
      }
    }
    if (isEmpty(preLine) && (isAttorney ? clientIn : attorneyIn)) {
      preLine = rich(`${isAttorney ? C : A} is here.`);
    }
  }
  return { preLine, preWarn };
}

function waitingCopy(
  view: TimingView,
  now: number,
  names: TimingNames,
  panel: DeadlinePanelCopy | null,
  act: (key: StageAction["key"], label: string, primary?: boolean) => void,
): Partial<RoomCopy> {
  const isAttorney = view.viewer_role === "attorney";
  const A = attorneyName(names, true);
  const a = attorneyName(names, false);
  const C = clientName(names, true);
  const c = clientName(names, false);
  const L = view.duration_minutes ?? 0;
  const attorneyIn = view.attorney_presence === "confirmed";
  const clientIn = view.client_presence === "confirmed";
  const hasPanel = panel !== null && !isEmpty(panel.title);
  if (view.request_path === "instant") {
    const other = isAttorney ? clientIn : attorneyIn;
    const title = other
      ? rich(`${isAttorney ? C : A} is here.`)
      : rich(`You’re ready. Waiting for ${isAttorney ? c : a}.`);
    let sub: Rich =
      !other && !isAttorney
        ? rich(`Your ${L} minutes start when ${a} joins.`)
        : EMPTY;
    let note: Rich = EMPTY;
    if (!other && view.joinable_at !== null) {
      if (
        isAttorney &&
        view.wait_kind !== null &&
        view.wait_until_at !== null
      ) {
        note = rich(
          `${clockText(Math.max(0, (view.wait_until_at - now) / 1000))} left to join.`,
        );
        if (
          view.wait_kind === "second" &&
          view.second_opportunity_end_at !== null &&
          view.readiness_at !== null &&
          view.second_opportunity_end_at - view.readiness_at < 120_000
        ) {
          sub = rich(
            `Shorter than usual so the full ${L} minutes still fit before your next commitment.`,
          );
        }
      } else if (
        !isAttorney &&
        view.readiness_at === null &&
        view.grace_end_at !== null &&
        now >= view.grace_end_at
      ) {
        note = rich(
          `${A} can still join until `,
          at(view.arrival_deadline_at),
          ". If not, this consultation won’t go ahead and we’ll show your options.",
        );
      }
    }
    return hasPanel
      ? { title, panel, note: EMPTY, sub: EMPTY }
      : { title, sub, note };
  }
  const start = view.scheduled_start_at ?? now;
  const rel = now - start;
  const autoEnd =
    view.auto_start_until_at !== null &&
    view.latest_full_start_at !== null &&
    view.latest_full_start_at > view.auto_start_until_at
      ? view.auto_start_until_at
      : view.review_at;
  const pastAuto = autoEnd !== null && now >= autoEnd;
  if (isAttorney) {
    if (rel < 0) {
      return {
        title: rich("Your consultation starts soon"),
        sub: rich(
          `${C} will join at the scheduled time. Please stay on this page.`,
        ),
      };
    }
    if (hasPanel) {
      return { title: rich(`Waiting for ${c} to join`), panel };
    }
    return {
      title: rich(`Waiting for ${c} to join`),
      sub: pastAuto
        ? clientIn
          ? rich(`${C} can choose to start now.`)
          : rich(
              `${C} isn’t connected; they can start if they return before `,
              at(view.latest_full_start_at),
              ".",
            )
        : EMPTY,
    };
  }
  let title: Rich =
    rel < 0
      ? rich("Your consultation starts soon")
      : rich(`Waiting for ${a} to join`);
  let sub: Rich = EMPTY;
  let note: Rich = EMPTY;
  if (!pastAuto) {
    sub = rich(`Your ${L} minutes start when ${a} joins.`);
    note = absenceReportNote(view, now, a, act);
  } else if (attorneyIn) {
    title = rich(
      `${A} has joined, ${lateMinutes(view, now)} min late. Start your full ${L} minutes now (ends `,
      at(now + L * 60_000),
      ")?",
    );
    act("start", "Start now", true);
    act("stop", "See my options");
  } else {
    sub = rich(
      `${A} hasn’t joined. You don’t need to keep waiting. A full start is still possible until `,
      at(view.latest_full_start_at),
      ".",
    );
    if (!hasPanel) {
      act("stop", "See my options");
    }
  }
  return hasPanel ? { title, sub, note, panel } : { title, sub, note };
}

function endedCopy(
  view: TimingView,
  now: number,
  context: RoomContext,
): Partial<RoomCopy> {
  const facts = endFactsOf(view, now);
  if (facts === null) {
    return {};
  }
  const isAttorney = view.viewer_role === "attorney";
  const A = attorneyName(context.names, true);
  const C = clientName(context.names, true);
  const L = view.duration_minutes ?? 0;
  const normalLine = rich(
    "Consultation ended at ",
    at(facts.endedAt),
    ` · ${facts.usedMinutes} of ${L} minutes used.`,
  );
  const personEnd = facts.endedBy !== "scheduled";
  // Final retest: the session is over without the client's first join (the
  // attorney's End before it, or the fixed end); the Consultation stays live
  // for Rosuno staff (spec 2.2, 2.5), and the attorney sees it ended.
  const noClient =
    isAttorney &&
    view.session_ended_at !== null &&
    view.client_first_joined_at === null;
  const endedLine =
    noClient && !personEnd
      ? rich(
          `${C} didn’t join in time.`,
          view.flagged_for_review === true ? ` ${FLAGGED_LINE}` : null,
        )
      : !isAttorney || !personEnd
        ? normalLine
        : view.ended_by === "client"
          ? rich("Ended by the client at ", at(facts.endedAt), ".")
          : rich("You ended the consultation at ", at(facts.endedAt), ".");
  const other = isAttorney ? C : A;
  const endedBy =
    facts.endedBy === "scheduled"
      ? "Scheduled end"
      : facts.endedBy === "both"
        ? `You and ${isAttorney ? clientName(context.names, false) : attorneyName(context.names, false)}`
        : facts.endedBy === "you"
          ? "You"
          : other;
  const endFacts: EndFact[] = [
    {
      term: "Type",
      value: rich(context.modality === "audio" ? "Audio" : "Video"),
    },
    { term: "Booked", value: rich(`${L} min`) },
    {
      term: "Started",
      value: facts.startedAt === null ? rich("—") : rich(at(facts.startedAt)),
    },
  ];
  if (facts.early && facts.remainingMinutes !== null) {
    endFacts.push({
      term: "Time remaining",
      value: rich(minutesText(facts.remainingMinutes)),
    });
  }
  endFacts.push({ term: "Ended by", value: rich(endedBy) });
  if (facts.reason !== null) {
    endFacts.push({
      term: "Reason",
      value: rich(END_REASON_LABELS[facts.reason]),
    });
  }
  return {
    endedLine,
    // Nothing was completed when the client never joined (no chip at the
    // fixed end; "Ended early" for the attorney's End before the first
    // join).
    endChip: facts.early ? "Ended early" : noClient ? "" : "Completed on time",
    endFacts: Object.freeze(endFacts),
    endNote:
      (facts.early && isAttorney
        ? "Who ended it, the reason, the time used and the time remaining are kept with this consultation for Rosuno staff."
        : "") +
      (noClient ? `${facts.early ? " " : ""}${STAFF_REVIEW_LINE}` : ""),
  };
}

// ---------------------------------------------------------------------------
// End dialogs and the end-by-agreement proposal
// ---------------------------------------------------------------------------

export const ATTORNEY_END_TITLE = "End the consultation?";
export const ATTORNEY_END_BODY =
  "This ends it for both of you and can’t be undone.";
export const attorneyEndRecordLine = (minutes: number) =>
  `${minutesText(minutes)} remain. Your reason, the time used and the time remaining are recorded with this consultation and visible to Rosuno staff.`;
export const END_REASON_LEGEND = "Reason (required)";
export const END_REASON_OPTIONS: readonly {
  readonly value: EndReason;
  readonly label: string;
}[] = Object.freeze([
  { value: "answered", label: "Client’s questions answered" },
  { value: "asked", label: "Client asked to end" },
  { value: "technical", label: "Technical problem" },
  { value: "other", label: "Other (describe)" },
]);
export const END_NOTE_LABEL = "Other (describe)";
export const KEEP_GOING_LABEL = "Keep going";
export const END_CONSULTATION_LABEL = "End consultation";
export const CLIENT_END_TITLE = "End the consultation for both of you?";
export const clientEndLeft = (minutes: number) =>
  `You have ${minutesText(minutes)} left.`;
export const clientEndRecordLine = (minutes: number) =>
  `${minutesText(minutes)} remain. The time used and the time remaining are recorded with this consultation.`;
export const CONTINUE_LABEL = "Continue consultation";
export const PROPOSE_END_LABEL = "Propose ending now";
export const REFERENCE_JOIN_LABEL = "Join the consultation room";
export const WITHDRAW_LABEL = "Withdraw";
export const proposalReceivedLine = (name: string, minutes: number) =>
  `${name} has proposed ending the consultation now. ${minutesText(minutes)} remain.`;
// Mid-sentence, the generic "The client" reads "the client" (final retest).
export const proposalSentLine = (name: string) =>
  `Waiting for ${name.replace(/^The /, "the ")} to agree. The consultation continues meanwhile.`;

// The other participant's name for the proposal lines.
export function proposalPartyName(
  view: TimingView,
  names: TimingNames,
): string {
  return view.viewer_role === "attorney"
    ? clientName(names, true)
    : attorneyName(names, true);
}

// ---------------------------------------------------------------------------
// Command messages
// ---------------------------------------------------------------------------

const NOTHING_CHANGED = "Nothing was changed.";
const FORM_INVALID: Message = Object.freeze({
  tone: "error",
  title: "Something was wrong with the form",
  body: "Please check the form and try again. Nothing was changed.",
});
const UNCONFIRMED_MESSAGE: Message = Object.freeze({
  tone: "warning",
  title: "We couldn’t confirm that",
  body: "Refresh the page to see whether it went through.",
});
const UNAVAILABLE_MESSAGE: Message = Object.freeze({
  tone: "error",
  title: "Something went wrong",
  body: "This couldn’t be done right now. Please try again later. Nothing was changed.",
});
const SIGN_IN_MESSAGE: Message = Object.freeze({
  tone: "warning",
  title: "Sign in to continue",
  body: "Your session has ended. Sign in again to continue.",
});
const STEP_UP_MESSAGE: Message = Object.freeze({
  tone: "warning",
  title: "Confirm your sign-in",
  body: "Nothing was sent. This needs a sign-in confirmed with a code from your authenticator app. Reload this page to confirm it, then try again.",
});
const DENIED_MESSAGE: Message = Object.freeze({
  tone: "error",
  title: "Not available",
  body: "This account can’t do that for this consultation. Nothing was changed.",
});

const OUTCOME_MESSAGES: Readonly<Record<string, Message>> = Object.freeze({
  too_early: {
    tone: "warning",
    title: "Not yet",
    body: `This isn’t available yet. ${NOTHING_CHANGED}`,
  },
  attorney_not_present: {
    tone: "warning",
    title: "Your attorney isn’t here",
    body: `You can start once your attorney has joined. ${NOTHING_CHANGED}`,
  },
  no_full_fit: {
    tone: "warning",
    title: "Can’t start in full",
    body: "Your full time no longer fits. See your options.",
  },
  opportunity_ended: {
    tone: "warning",
    title: "Can’t start in full",
    body: "Your full time no longer fits. See your options.",
  },
  join_closed: {
    tone: "warning",
    title: "The time to join has passed.",
    body: "Had a technical problem? Tell us what happened.",
  },
  automatic_start: {
    tone: "information",
    title: "Your consultation starts automatically",
    body: `Join the consultation and it starts at the scheduled time when you’re both here. ${NOTHING_CHANGED}`,
  },
  talk_now_joining: {
    tone: "warning",
    title: "Can’t be cancelled now",
    body: `Your attorney can still join. If they don’t join in time, Rosuno flags it for review and shows your options. ${NOTHING_CHANGED}`,
  },
  reason_required: FORM_INVALID,
  confirmation_required: FORM_INVALID,
  not_found: {
    tone: "error",
    title: "Not available",
    body: `This consultation isn’t available. ${NOTHING_CHANGED}`,
  },
  configuration_unavailable: UNAVAILABLE_MESSAGE,
  ended: {
    tone: "information",
    title: "This consultation has ended",
    body: NOTHING_CHANGED,
  },
  not_applicable: {
    tone: "information",
    title: "Not available",
    body: `This doesn’t apply to this consultation now. ${NOTHING_CHANGED}`,
  },
  legacy: {
    tone: "information",
    title: "Not available",
    body: `This doesn’t apply to this consultation. ${NOTHING_CHANGED}`,
  },
  not_open_yet: {
    tone: "information",
    title: "Not open yet",
    body: `The consultation room isn’t open yet. Please come back at the time shown. ${NOTHING_CHANGED}`,
  },
  not_ready: {
    tone: "information",
    title: "Not ready yet",
    body: `This consultation can’t be started yet. ${NOTHING_CHANGED}`,
  },
  window_passed: {
    tone: "warning",
    title: "The time has passed",
    body: `The full time no longer fits, so the consultation can’t be started now. ${NOTHING_CHANGED}`,
  },
  attorney_in_consultation: {
    tone: "warning",
    title: "Can’t start yet",
    body: `The consultation can’t be started right now. ${NOTHING_CHANGED}`,
  },
  payment_not_ready: {
    tone: "information",
    title: "Confirming the payment",
    body: `The payment is still being confirmed — try again in a moment. ${NOTHING_CHANGED}`,
  },
  not_eligible: {
    tone: "warning",
    title: "Can’t be started",
    body: `This consultation can’t be started now. ${NOTHING_CHANGED}`,
  },
  eligibility_unavailable: {
    tone: "error",
    title: "Couldn’t be checked",
    body: `The consultation couldn’t be checked right now. ${NOTHING_CHANGED} Please try again later.`,
  },
  conflict: {
    tone: "error",
    title: "Couldn’t be completed",
    body: `This couldn’t be completed. ${NOTHING_CHANGED} Reload the page and try again.`,
  },
  not_live: {
    tone: "warning",
    title: "Not running",
    body: `The consultation isn’t running. ${NOTHING_CHANGED}`,
  },
});

const SUCCESS_MESSAGES: Readonly<
  Partial<Record<TimingCommand, Readonly<Record<string, Message>>>>
> = Object.freeze({
  report_absence: {
    recorded: {
      tone: "success",
      title: "Thanks — we’ve noted it",
      body: "We’ve noted that your attorney hasn’t joined.",
    },
    already_recorded: {
      tone: "information",
      title: "Already noted",
      body: "We’ve already noted that your attorney hasn’t joined.",
    },
    attorney_present: {
      tone: "information",
      title: "Your attorney is here",
      body: `Your attorney has joined. ${NOTHING_CHANGED}`,
    },
  },
  client_start: {
    started: {
      tone: "success",
      title: "Your consultation has started",
      body: "Your full time is running now.",
    },
    already_started: {
      tone: "information",
      title: "Already started",
      body: "Your consultation has already started.",
    },
  },
  stop_waiting: {
    stopped: {
      tone: "information",
      title: "You’ve stopped waiting",
      body: "Choose what happens next below.",
    },
    already_ended: {
      tone: "information",
      title: "Already ended",
      body: "The start opportunity has already ended. Choose what happens next below.",
    },
    already_started: {
      tone: "information",
      title: "Already started",
      body: "Your consultation has already started.",
    },
  },
  recovery_choice: {
    recorded: {
      tone: "success",
      title: "Recorded",
      body: "We’ve recorded your choice.",
    },
    already_recorded: {
      tone: "information",
      title: "Already recorded",
      body: "Your choice was already recorded.",
    },
  },
  end_early: {
    completed: {
      tone: "success",
      title: "Consultation ended",
      body: "The consultation has ended for both of you.",
    },
    session_ended: {
      tone: "success",
      title: "Consultation ended",
      body: "The consultation has ended. Rosuno staff review what happens next.",
    },
    not_early: {
      tone: "information",
      title: "The scheduled time is over",
      body: "End the consultation to complete it.",
    },
    not_started: {
      tone: "warning",
      title: "Not started",
      body: `The consultation hasn’t started. ${NOTHING_CHANGED}`,
    },
  },
  client_end: {
    completed: {
      tone: "success",
      title: "Consultation ended",
      body: "The consultation has ended for both of you.",
    },
    not_early: {
      tone: "information",
      title: "The scheduled time is over",
      body: "The consultation is ending at its scheduled time.",
    },
    not_started: {
      tone: "warning",
      title: "Not started",
      body: `The consultation hasn’t started. ${NOTHING_CHANGED}`,
    },
  },
  propose_end: {
    proposed: {
      tone: "success",
      title: "Proposal sent",
      body: "The consultation continues while the other participant decides.",
    },
    already_proposed: {
      tone: "information",
      title: "Already proposed",
      body: "A proposal to end is already open.",
    },
    not_live: {
      tone: "warning",
      title: "Not running",
      body: `The consultation isn’t running. ${NOTHING_CHANGED}`,
    },
  },
  answer_proposal: {
    accepted: {
      tone: "success",
      title: "Consultation ended",
      body: "You both agreed to end the consultation.",
    },
    declined: {
      tone: "information",
      title: "The consultation continues",
      body: "You chose to continue.",
    },
    lapsed: {
      tone: "information",
      title: "The proposal is no longer open",
      body: NOTHING_CHANGED,
    },
  },
  withdraw_proposal: {
    withdrawn: {
      tone: "information",
      title: "Proposal withdrawn",
      body: "The consultation continues.",
    },
  },
});

// The message for one command's answer; null for the idle state, a join that
// went ahead and a silent tick.
export function timingMessage(state: TimingActionState): Message | null {
  switch (state.status) {
    case "idle":
      return null;
    case "invalid":
      return FORM_INVALID;
    case "unconfirmed":
      return UNCONFIRMED_MESSAGE;
    case "unavailable":
      return UNAVAILABLE_MESSAGE;
    case "sign-in-required":
      return SIGN_IN_MESSAGE;
    case "denied":
      return DENIED_MESSAGE;
    case "step-up-required":
      return STEP_UP_MESSAGE;
    case "outcome": {
      if (state.command === "tick") {
        return null;
      }
      const own = SUCCESS_MESSAGES[state.command]?.[state.outcome];
      if (own !== undefined) {
        return own;
      }
      if (
        state.command === "join" &&
        ["present", "waiting", "started", "live", "legacy"].includes(
          state.outcome,
        )
      ) {
        return null;
      }
      return OUTCOME_MESSAGES[state.outcome] ?? UNCONFIRMED_MESSAGE;
    }
  }
}

// ---------------------------------------------------------------------------
// Lists and cards: the short status line
// ---------------------------------------------------------------------------

export type TimingStatus = {
  readonly pill: string | null;
  readonly line: Rich;
};

// The status line for a list row or card (the reference's card t/s lines,
// MAIN:4928 and 4980): the window's short lines, or the stage's outcome.
export function timingStatusOf(
  view: TimingView,
  now: number,
  names: TimingNames,
): TimingStatus {
  const window = joinWindowOf(view, now);
  const panel = deadlinePanelOf(window, view, now, names);
  if (panel !== null) {
    const pill =
      panel.kind === "client_late"
        ? view.viewer_role === "client"
          ? "Started · join now"
          : "Started"
        : panel.kind === "att_late" || panel.kind === "att_late_full"
          ? view.viewer_role === "client"
            ? "Attorney running late"
            : "Running late"
          : null;
    return Object.freeze({
      pill,
      line: rich(...panel.t, isEmpty(panel.s) ? null : " · ", ...panel.s),
    });
  }
  const stage = roomStageOf(view, now);
  switch (stage.phase) {
    case "cant":
    case "released":
    case "recovery":
    case "cutoff":
      return Object.freeze({
        pill: view.flagged_for_review === true ? "Flagged for review" : null,
        line: rich(
          stage.phase === "recovery"
            ? "Choose what happens next."
            : stage.phase === "cutoff"
              ? "The time to join has passed."
              : "This consultation won’t go ahead.",
        ),
      });
    case "live":
      return Object.freeze({
        pill: "Live",
        line: rich(
          minutesLeftLine(
            view.fixed_end_at === null
              ? 0
              : minutesLeft(view.fixed_end_at, now),
          ),
        ),
      });
    default:
      return Object.freeze({ pill: null, line: EMPTY });
  }
}

// ---------------------------------------------------------------------------
// Staff: the timeline and review labels
// ---------------------------------------------------------------------------

export const STAFF_TIMELINE_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    attorney_joined: "Attorney joined",
    attorney_left: "Attorney left",
    attorney_uncertain: "Attorney presence uncertain (connection lost)",
    client_connected: "Client connected",
    client_left: "Client left",
    client_lost: "Client connection lost",
    absence_reported:
      "Client reported the attorney hasn’t joined (provisional)",
    client_started: "Client agreed to start late",
    client_stopped_waiting: "Client stopped waiting",
    client_ended: "Client ended the consultation",
    attorney_ended: "Attorney ended the consultation",
    completed_early: "Completed · ended early",
  });

export const RECOVERY_CHOICE_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    new_time: "Pick a new time",
    another_attorney: "Find another attorney",
    refund_review: "Request a refund review (recorded only — no outcome)",
  });

export const STAFF_DEADLINE_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    scheduled_start_at: "Scheduled start (S)",
    latest_full_start_at: "Latest full start (R)",
    paid_start_at: "Paid start (P)",
    fixed_end_at: "Fixed end (E)",
    first_join_cutoff_at: "Client first-join cutoff",
    joinable_at: "Joinable (J0)",
    grace_end_at: "Joining window end (G)",
    arrival_deadline_at: "Attorney-arrival deadline (AD)",
    ready_by_at: "Ready by",
    attorney_observed_at: "Observation at start + auto start",
  });

export const REVIEW_RULE_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    start_not_made: "Start not made",
    talk_now_not_ready: "Talk Now not ready",
    first_join_missed: "First join missed",
  });

export const TIMING_REVIEW_KIND_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    consultation_timing_review: "Consultation timing review",
    refund_review_request: "Refund review requested — no outcome decided",
    completion_payment_review: "Completion payment review",
  });

// "Attorney ended the consultation · reason: {label} · before the client’s
// first join · {n} min used" (the description of "Other" is withheld).
export function attorneyEndedLine(
  reason: EndReason | null,
  beforeFirstJoin: boolean,
  usedSeconds: number | null,
): string {
  const parts = [STAFF_TIMELINE_LABELS.attorney_ended];
  if (reason !== null) {
    parts.push(
      `reason: ${reason === "other" ? "Other — description withheld" : END_REASON_LABELS[reason]}`,
    );
  }
  if (beforeFirstJoin) {
    parts.push("before the client’s first join");
  }
  if (usedSeconds !== null) {
    parts.push(`${Math.floor(usedSeconds / 60)} min used`);
  }
  return parts.join(" · ");
}

const OBSERVATION_LABELS: Readonly<Record<string, string>> = Object.freeze({
  started: "started",
  present_not_started: "attorney present, not started",
  uncertain: "attorney presence uncertain",
  absent: "attorney absent",
});

// Staff's "How it ended". The outcome code early_by_agreement also records a
// one-sided early end (spec), so a recorded unilateral end names who ended
// it rather than an agreement; an end before the first join does not end the
// Consultation and keeps the outcome label.
export function staffEndedHowText(
  outcomeLabel: string | null,
  end: {
    readonly endedBy: string;
    readonly mode: string;
    readonly reasonCode: EndReason | null;
    readonly beforeFirstJoin: boolean;
    readonly early: boolean;
  } | null,
): string | null {
  if (
    end === null ||
    !end.early ||
    end.beforeFirstJoin ||
    end.mode !== "unilateral" ||
    (end.endedBy !== "attorney" && end.endedBy !== "client")
  ) {
    return outcomeLabel;
  }
  const who = end.endedBy === "attorney" ? "the attorney" : "the client";
  const reason =
    end.reasonCode === null
      ? ""
      : end.reasonCode === "other"
        ? " (reason: other)"
        : ` (reason: ${END_REASON_LABELS[end.reasonCode].toLowerCase()})`;
  return `Ended early by ${who}${reason}`;
}

// One timeline entry's label (the reference's staff labels, MAIN:3009-3015).
export function timelineLabel(
  entry: TimelineEntry,
  end: StaffTimeline["end"],
): string {
  switch (entry.event) {
    case "recovery_choice":
      return `Client chose a recovery option: ${RECOVERY_CHOICE_LABELS[entry.detail ?? ""] ?? "Recorded"}`;
    case "attorney_ended":
      return attorneyEndedLine(
        end?.reasonCode ?? null,
        end?.beforeFirstJoin ?? false,
        end?.usedSeconds ?? null,
      );
    case "both_ended":
      return "Both participants agreed to end the consultation";
    case "fixed_end":
      return "Completed at the fixed end";
    case "observation":
      return `Observation at start + auto start: ${OBSERVATION_LABELS[entry.detail ?? ""] ?? "recorded"}`;
    case "flagged":
      return `Flagged for review · ${REVIEW_RULE_LABELS[entry.detail ?? ""] ?? "Consultation timing review"}`;
    default:
      return STAFF_TIMELINE_LABELS[entry.event] ?? entry.event;
  }
}

export const SHOW_DESCRIPTION_LABEL = "Show description";
export const SHOW_DESCRIPTION_NOTE =
  "Viewing the description is recorded in the audit log.";
