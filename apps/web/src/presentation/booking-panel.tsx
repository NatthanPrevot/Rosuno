"use client";

// The profile's booking panel (DEV-001 release 6, pass 17b; the owner's
// directive: "Restore the exact established visual presentation from
// AttorneyCard.dc.html, Profile.dc.html, Browse.dc.html and the scheduling
// reference workflows"; Profile.dc.html 84-190 and its logic 208-420).
//
// The reference's state machine with its own markup and state classes
// (`.tabs button.on`, `.dopt.on`, `.fmt button.on`, `.cal .d.sel`,
// `.slot.on`), bound to real data: the attorney's public offers (one chip
// per length, the type chosen separately; "from $X" when the types of a
// length are priced differently), the jurisdiction's lengths and types
// ("Not offered" otherwise), and the database's own bookable start times
// for the chosen length and type, read per month from the first-party
// route handler (public_attorney_booking_starts: the starts request creation
// accepts now, nothing for an unlisted attorney or an unpriced offer). The
// tabs, length, type, month, date and time are client state, kept in the
// address with the history's replaceState (no navigation, no scroll jump),
// so a link, a reload and the Review's "Edit" open the same choice.
//
// Decision register row 39: Continue carries exactly the chosen length,
// type, start and the listed price shown (the option value, the start as a
// UTC minute, the price with its currency) and nothing else; a time chosen
// earlier that is no longer offered is never replaced by another: it is
// cleared and the change is said (the reference's T4 rule). Continue posts
// to the booking continuation's server action, which answers the page to
// open (sign-in for a visitor, else the Review); the server checks every
// value again and decides everything. Nothing here holds, books or prices
// anything, and nothing writes an inline style (style-src 'self').

import { useRouter } from "next/navigation";
import {
  useActionState,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";

import { ActionDestination, FormSubmit } from "./app-link.tsx";
import { counterpartPartText, dualZoneText } from "./dual-zone.tsx";
import { zonedText, zoneLabelText } from "./local-time.tsx";
import {
  lengthPriceText,
  listPriceText,
  modalityText,
  responseWindowText,
} from "./request-labels.ts";

export type PanelOffer = {
  readonly modality: string;
  readonly durationMinutes: number;
  readonly listedPriceMinor: number;
  readonly currency: string;
};

export type PanelTab = "instant" | "scheduled";

// DEV-001 release 6 staging fixes (P4; public_attorney_talk_now_lengths):
// per length, whether Talk Now can be requested for it now and whether a
// start can be booked for it (durations and booleans only).
export type PanelTalkLength = {
  readonly minutes: number;
  readonly fitsNow: boolean;
  readonly schedulable: boolean;
};

// DEV-001 release 6 staging fixes (P4; public_jurisdiction_hold_period): the
// jurisdiction's scheduled response window and payment reservation, or null
// when not configured.
export type PanelHoldPeriod = {
  readonly responseWindowSeconds: number | null;
  readonly reservationSeconds: number | null;
};

// The choice the panel opens with (the address's own checked values).
export type PanelInitial = {
  readonly tab: PanelTab | null;
  readonly length: number | null;
  readonly type: string | null;
  // A calendar date in the viewer's zone ("YYYY-MM-DD"), or null.
  readonly date: string | null;
  // The exact start (an ISO instant), or null.
  readonly slot: string | null;
};

export type PanelFields = readonly (readonly [string, string])[];

export type BookingContinueState = { readonly destination: string | null };

// Where Continue goes: the booking continuation's server action with the
// selection's own fields for each path (the profile), the Review of one of
// the client's own Referrals (the Review's own chooser), or nowhere (the
// attorney's own preview).
export type PanelContinuation =
  | {
      readonly kind: "action";
      readonly action: (
        previous: BookingContinueState,
        formData: FormData,
      ) => Promise<BookingContinueState>;
      readonly fields: {
        readonly instant: PanelFields | null;
        readonly scheduled: PanelFields | null;
      };
    }
  | {
      readonly kind: "review";
      readonly referralId: string;
      readonly path: PanelTab;
    }
  | { readonly kind: "preview" }
  // DEV-001 release 6 staging fixes (P3): a time change of one of the
  // client's own Consultations: Continue opens its review.
  | { readonly kind: "time-change"; readonly consultationId: string };

// DEV-001 release 6 staging fixes (P3, spec 4.3): the panel in "time-change"
// mode: the Consultation's length and type are kept and shown, not chosen;
// the open times are the client's own selectable new starts
// (client_time_change_starts through the reschedule page's first-party
// route); the texts are the time change's own.
export type PanelTimeChange = {
  readonly consultationId: string;
  readonly title: string;
  readonly intro: string;
  readonly keptNote: string;
  readonly holdNote: string;
  // A notice above the calendar (a time no longer available), or null.
  readonly notice: string | null;
};

type StartsEntry =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | {
      readonly status: "ready";
      readonly starts: readonly { readonly start: string }[];
    };

const WEEKDAYS = Object.freeze(["S", "M", "T", "W", "T", "F", "S"]);
const MONTHS = Object.freeze([
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
]);
const DAY_KEY = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

// 0, 1, ... count - 1.
const range = (count: number): number[] => [...Array(count).keys()];

// The calendar day ("YYYY-MM-DD") of an instant in a zone (the viewer's own
// when undefined).
function dayKeyOf(at: number, zone: string | undefined): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(at));
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const civil = (year: number, month: number, date: number) =>
  new Date(Date.UTC(year, month - 1, date));

// "Thursday, Dec 3" for a calendar date.
function dayTitleOf(key: string): string {
  const match = DAY_KEY.exec(key);
  if (match === null) {
    return key;
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "short",
    day: "numeric",
  }).format(civil(Number(match[1]), Number(match[2]), Number(match[3])));
}

// "Thu, Dec 3" for a calendar date.
function dayLabelOf(key: string): string {
  const match = DAY_KEY.exec(key);
  if (match === null) {
    return key;
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(civil(Number(match[1]), Number(match[2]), Number(match[3])));
}

// A clock time in the zone without its name; inside a repeated hour the
// times that would read alike carry their offset (design SD-4).
function clockTextsOf(
  instants: readonly string[],
  zone: string | undefined,
): readonly string[] {
  const text = (at: string, offset: boolean) =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hour: "numeric",
      minute: "2-digit",
      ...(offset ? { timeZoneName: "shortOffset" as const } : {}),
    }).format(new Date(at));
  const plain = instants.map((at) => text(at, false));
  return plain.map((label, index) =>
    plain.indexOf(label) !== plain.lastIndexOf(label)
      ? text(instants[index], true)
      : label,
  );
}

// The month after "YYYY-MM".
function nextMonthOf(key: string): string {
  const [year, month] = key.split("-").map(Number);
  return month === 12
    ? `${year + 1}-01`
    : `${year}-${String(month + 1).padStart(2, "0")}`;
}

// The range read for one month: the month in the viewer's own zone (its
// first midnight to the next month's; at most 31 days and an hour, inside
// the database's 32 days), the starts then kept by their day in that zone.
function monthRangeOf(key: string): {
  readonly from: string;
  readonly to: string;
} {
  const [year, month] = key.split("-").map(Number);
  return {
    from: new Date(year, month - 1, 1).toISOString(),
    to: new Date(year, month, 1).toISOString(),
  };
}

function CheckIcon() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m5 12.5 4.5 4.5L19 7" />
    </svg>
  );
}

function VideoIcon() {
  return (
    <svg
      className="cux-ico"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="6" width="13" height="12" rx="2.5" />
      <path d="m16 10 5-3v10l-5-3" />
    </svg>
  );
}

function AudioIcon() {
  return (
    <svg
      className="cux-ico"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5.6 3.5h2.9l1.6 4.1-2.1 1.3a11.2 11.2 0 0 0 7.1 7.1l1.3-2.1 4.1 1.6v2.9a2 2 0 0 1-2.2 2A16.6 16.6 0 0 1 3.6 5.7a2 2 0 0 1 2-2.2z" />
    </svg>
  );
}

function CalendarIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg
      className="rz-bp-chev"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </svg>
  );
}

function ArrowIcon({ back }: { readonly back: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={back ? "m15 6-6 6 6 6" : "m9 6 6 6-6 6"} />
    </svg>
  );
}

const isAudio = (modality: string) => /audio|phone/.test(modality);

// The type's description (the reference's titles).
function typeHintOf(modality: string): string {
  if (/video/.test(modality)) {
    return "In your browser · camera and mic";
  }
  if (isAudio(modality)) {
    return "In your browser · mic only, no phone call";
  }
  return modalityText(modality);
}

// The option value the Review page reads ("modality-duration").
export const optionOf = (modality: string, minutes: number) =>
  `${modality}-${minutes}`;

// A UTC minute written "YYYYMMDDHHMM" (the continuation's own form).
function slotKeyOf(instant: string): string {
  const iso = new Date(instant).toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}`;
}

const priceKeyOf = (offer: PanelOffer) =>
  `${offer.listedPriceMinor}-${offer.currency.toLowerCase()}`;

// The viewer's own zone once the browser can name it (undefined: the
// browser's own), UTC on the server and the first render.
function useViewerZone(): {
  readonly zone: string | undefined;
  readonly label: string;
  readonly ready: boolean;
} {
  const [state, setState] = useState<{
    readonly zone: string | undefined;
    readonly label: string;
    readonly ready: boolean;
  }>({ zone: "UTC", label: "Times in UTC", ready: false });
  useEffect(() => {
    try {
      setState({
        zone: undefined,
        label: zoneLabelText("Times in", true),
        ready: true,
      });
    } catch {
      // The UTC view stays.
    }
  }, []);
  return state;
}

// DEV-001 release 6 staging fixes (P4; the batch-1 hold-period gap): how
// long the attorney has to respond to a held time, from the jurisdiction's
// policy, or an honest "per policy" line when it is not configured or read.
export function holdPeriodText(period: PanelHoldPeriod | null): string {
  if (period === null || period.responseWindowSeconds === null) {
    return "How long the time is held is set by Rosuno’s policy for this jurisdiction.";
  }
  const respond = `they have up to ${responseWindowText(period.responseWindowSeconds)} to respond`;
  return period.reservationSeconds === null
    ? `Once you send, ${respond}.`
    : `Once you send, complete payment within ${responseWindowText(period.reservationSeconds)}; then ${respond}.`;
}

export function BookingPanel({
  name,
  attorneyId,
  jurisdictionId,
  offers,
  lengths,
  types,
  talkNow,
  schedule,
  nextOpening,
  initial,
  continuation,
  syncAddress,
  footerNote = null,
  talkLengths = null,
  holdPeriod = null,
  attorneyZone = null,
  mode = "booking",
  timeChange = null,
}: {
  // The attorney's display name, as recorded (pass 15c).
  readonly name: string;
  readonly attorneyId: string;
  readonly jurisdictionId: string;
  // The attorney's public offers in the jurisdiction.
  readonly offers: readonly PanelOffer[];
  // The lengths (minutes, ascending) and types the chips and radios show:
  // the jurisdiction's own, with every offered one.
  readonly lengths: readonly number[];
  readonly types: readonly string[];
  // Whether the attorney can be asked to talk now, and whether a start is
  // bookable in the horizon (the first bookable start: nextOpening).
  readonly talkNow: boolean;
  readonly schedule: boolean;
  readonly nextOpening: string | null;
  readonly initial: PanelInitial;
  readonly continuation: PanelContinuation;
  // Whether the choice is kept in the address (the profile).
  readonly syncAddress: boolean;
  // A line above the footer's summary (the Review's chooser).
  readonly footerNote?: ReactNode;
  // DEV-001 release 6 staging fixes (P4): the Talk Now lengths (null when
  // not read) and the hold period (null when not read).
  readonly talkLengths?: readonly PanelTalkLength[] | null;
  readonly holdPeriod?: PanelHoldPeriod | null;
  // DEV-001 release 6 staging fixes (owner direction 2026-12-07): the
  // attorney's scheduling zone (the public reads' scheduling_timezone_name);
  // when it differs from the viewer's at a time, the next opening, each open
  // time and the chosen time also show the attorney's time ("… for
  // {name}"); null (unknown) or the same zone shows the viewer's time alone,
  // as before. Display only.
  readonly attorneyZone?: string | null;
  // DEV-001 release 6 staging fixes (P3): "time-change" with its details
  // (the continuation is then the time change's own).
  readonly mode?: "booking" | "time-change";
  readonly timeChange?: PanelTimeChange | null;
}) {
  const router = useRouter();
  const changing =
    mode === "time-change" &&
    timeChange !== null &&
    continuation.kind === "time-change";
  const { zone, label: zoneLabel, ready: zoneReady } = useViewerZone();
  // The attorney's zone once the viewer's own is known (the server and the
  // first render show UTC alone).
  const otherZone = zoneReady ? attorneyZone : null;
  const offered = (minutes: number, modality: string | null) =>
    offers.filter(
      (offer) =>
        offer.durationMinutes === minutes &&
        (modality === null || offer.modality === modality),
    );
  // DEV-001 release 6 staging fixes (L2): when only one way to talk is
  // offered (Talk now or Schedule a time), it is chosen from the start, and
  // when the attorney offers one consultation type, that type is.
  const firstTab: PanelTab | "" =
    initial.tab === "instant" && talkNow
      ? "instant"
      : initial.tab === "scheduled" && schedule
        ? "scheduled"
        : talkNow && !schedule
          ? "instant"
          : schedule && !talkNow
            ? "scheduled"
            : "";
  const onlyType =
    new Set(offers.map((offer) => offer.modality)).size === 1
      ? (offers[0]?.modality ?? null)
      : null;
  const [tab, setTabState] = useState<PanelTab | "">(firstTab);
  const [blocked] = useState(
    initial.tab === "instant" && !talkNow
      ? `${name} isn’t available to talk right now.${schedule ? " Schedule a time instead." : ""}`
      : initial.tab === "scheduled" && !schedule
        ? `${name} has no open times right now.${talkNow ? " You can ask to talk now instead." : ""}`
        : null,
  );
  const [length, setLength] = useState<number | null>(
    initial.length !== null && offered(initial.length, null).length > 0
      ? initial.length
      : null,
  );
  const [type, setType] = useState<string | null>(
    initial.type !== null &&
      offers.some(
        (offer) =>
          offer.modality === initial.type &&
          (initial.length === null || offer.durationMinutes === initial.length),
      )
      ? initial.type
      : onlyType,
  );
  const [day, setDay] = useState<string | null>(
    initial.date !== null && DAY_KEY.test(initial.date) ? initial.date : null,
  );
  const [slot, setSlot] = useState<string | null>(initial.slot);
  const [slotNote, setSlotNote] = useState<string | null>(null);
  const [shownMonth, setShownMonth] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  const [starts, setStarts] = useState<Readonly<Record<string, StartsEntry>>>(
    {},
  );
  const [pendingReview, startReview] = useTransition();

  const isSched = tab === "scheduled";
  const isTalk = tab === "instant";
  // The chosen offer (length and type), and the type to read starts with
  // while none is chosen (the starts do not depend on it).
  const chosen =
    length === null || type === null
      ? null
      : (offered(length, type)[0] ?? null);
  const readType =
    type ??
    (length === null ? null : (offered(length, null)[0]?.modality ?? null));

  // Today and the two months the calendar shows (the viewer's own).
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
  }, []);
  const todayKey = now === null ? null : dayKeyOf(now, zone);
  const firstMonth = todayKey === null ? null : todayKey.slice(0, 7);
  const months =
    firstMonth === null ? [] : [firstMonth, nextMonthOf(firstMonth)];
  const preferredMonth =
    day !== null && months.includes(day.slice(0, 7))
      ? day.slice(0, 7)
      : slot !== null &&
          months.includes(dayKeyOf(Date.parse(slot), zone).slice(0, 7))
        ? dayKeyOf(Date.parse(slot), zone).slice(0, 7)
        : nextOpening !== null &&
            months.includes(dayKeyOf(Date.parse(nextOpening), zone).slice(0, 7))
          ? dayKeyOf(Date.parse(nextOpening), zone).slice(0, 7)
          : firstMonth;
  const month =
    shownMonth !== null && months.includes(shownMonth)
      ? shownMonth
      : preferredMonth;
  const startsKey =
    isSched && length !== null && readType !== null && month !== null
      ? `${optionOf(readType, length)}|${month}`
      : null;
  const entry = startsKey === null ? null : (starts[startsKey] ?? null);

  // The month's starts, read once per option and month (a read started is
  // never repeated or dropped while the panel is shown).
  const requested = useRef(new Set<string>());
  const mounted = useRef(true);
  const [attempt, setAttempt] = useState(0);
  const retryStarts = () => {
    if (startsKey === null) {
      return;
    }
    requested.current = new Set(
      [...requested.current].filter((key) => key !== startsKey),
    );
    setStarts((all) =>
      Object.fromEntries(
        Object.entries(all).filter(([key]) => key !== startsKey),
      ),
    );
    setAttempt((n) => n + 1);
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (startsKey === null || !zoneReady || requested.current.has(startsKey)) {
      return;
    }
    requested.current.add(startsKey);
    const [option, monthKey] = startsKey.split("|");
    const { from, to } = monthRangeOf(monthKey);
    setStarts((all) => ({ ...all, [startsKey]: { status: "loading" } }));
    // A first-party read (the browser's default same-origin credentials):
    // the public starts of the offer, or (a time change) the client's own
    // selectable new starts.
    const address =
      changing && timeChange !== null
        ? `/client/consultations/${timeChange.consultationId}/reschedule/starts?${new URLSearchParams({ from, to }).toString()}`
        : `/attorneys/${attorneyId}/starts?${new URLSearchParams({
            jurisdiction: jurisdictionId,
            option,
            from,
            to,
          }).toString()}`;
    fetch(address, {
      cache: "no-store",
    })
      .then(async (response) => {
        const body: unknown = response.ok ? await response.json() : null;
        const list =
          body !== null &&
          typeof body === "object" &&
          (body as { status?: unknown }).status === "ready" &&
          Array.isArray((body as { starts?: unknown }).starts)
            ? ((body as { starts: unknown[] }).starts.filter(
                (item) =>
                  item !== null &&
                  typeof item === "object" &&
                  typeof (item as { start?: unknown }).start === "string",
              ) as { start: string }[])
            : null;
        if (mounted.current) {
          setStarts((all) => ({
            ...all,
            [startsKey]:
              list === null
                ? { status: "unavailable" }
                : { status: "ready", starts: list },
          }));
        }
      })
      .catch(() => {
        if (mounted.current) {
          setStarts((all) => ({
            ...all,
            [startsKey]: { status: "unavailable" },
          }));
        }
      });
  }, [
    startsKey,
    zoneReady,
    attempt,
    attorneyId,
    jurisdictionId,
    changing,
    timeChange,
  ]);

  // The shown month's starts grouped by the viewer's day.
  const byDay = useMemo(() => {
    const groups = new Map<string, string[]>();
    if (entry?.status !== "ready" || month === null) {
      return groups;
    }
    for (const item of entry.starts) {
      const key = dayKeyOf(Date.parse(item.start), zone);
      if (key.slice(0, 7) !== month) {
        continue;
      }
      groups.set(key, [...(groups.get(key) ?? []), item.start]);
    }
    return groups;
  }, [entry, month, zone]);
  const daySlots = day === null ? [] : (byDay.get(day) ?? []);

  // A start chosen without its date (a link with the time only) opens its
  // own date in the viewer's zone.
  useEffect(() => {
    if (zoneReady && slot !== null && day === null) {
      setDay(dayKeyOf(Date.parse(slot), zone));
    }
  }, [zoneReady, slot, day, zone]);

  // The reference's T4 rule: a time (or date) chosen earlier that is no
  // longer offered is never replaced; it is cleared and the change is said.
  useEffect(() => {
    if (
      !isSched ||
      entry?.status !== "ready" ||
      day === null ||
      month === null ||
      day.slice(0, 7) !== month
    ) {
      return;
    }
    if (slot !== null && !daySlots.includes(slot)) {
      const time = zonedText(slot, "slot-plain", zone);
      setSlot(null);
      setSlotNote(
        `The ${time} time is no longer open for ${length} min. Your length, type and date are kept — please choose another time.`,
      );
    } else if (slot === null && daySlots.length === 0 && byDay.size > 0) {
      setSlotNote(
        `${dayLabelOf(day)} has no open times for ${length} min. Your length and type are kept — please choose another date.`,
      );
      setDay(null);
    }
  }, [isSched, entry, day, month, slot, daySlots, byDay, zone, length]);

  // The choice in the address (no navigation, the scroll position kept).
  useEffect(() => {
    if (!syncAddress) {
      return;
    }
    try {
      const address = new URL(window.location.href);
      // The panel's own keys, rebuilt after every other value of the address.
      const choice: readonly (readonly [string, string | null])[] = [
        ["book", tab === "" ? null : tab],
        ["length", length === null ? null : String(length)],
        ["type", type],
        ["date", isSched ? day : null],
        ["time", isSched && slot !== null ? slotKeyOf(slot) : null],
      ];
      const kept = [...address.searchParams].filter(
        ([key]) => !choice.some(([own]) => own === key),
      );
      address.search = new URLSearchParams([
        ...kept,
        ...choice.flatMap(([key, value]) =>
          value === null ? [] : [[key, value] as [string, string]],
        ),
      ]).toString();
      if (address.href !== window.location.href) {
        window.history.replaceState(
          null,
          "",
          `${address.pathname}${address.search}${address.hash}`,
        );
      }
    } catch {
      // The address keeps its earlier choice.
    }
  }, [syncAddress, tab, length, type, day, slot, isSched]);

  const setTab = (next: PanelTab) => {
    setErr(false);
    setTabState(next);
    if (next !== "scheduled") {
      setSlotNote(null);
    }
    setTimeout(() => {
      document.getElementById(`pm-tab-${next}`)?.focus({ preventScroll: true });
    }, 30);
  };
  const pickLength = (minutes: number) => {
    if (offered(minutes, null).length === 0) {
      return;
    }
    setErr(false);
    setLength(minutes);
    if (type !== null && offered(minutes, type).length === 0) {
      setType(null);
    }
    setSlotNote(null);
  };
  const pickType = (modality: string) => {
    if (offered(length ?? 0, modality).length === 0 && length !== null) {
      return;
    }
    if (length === null && !offers.some((o) => o.modality === modality)) {
      return;
    }
    setErr(false);
    setType(modality);
  };
  const pickDay = (key: string) => {
    if (!byDay.has(key)) {
      return;
    }
    setErr(false);
    setDay(key);
    setSlot(null);
    setSlotNote(null);
  };

  const missing: "mode" | "dur" | "mod" | "day" | "slot" | null =
    tab === ""
      ? "mode"
      : length === null
        ? "dur"
        : type === null || chosen === null
          ? "mod"
          : isSched && slot === null
            ? day === null
              ? "day"
              : "slot"
            : null;
  const ready = missing === null;
  const needText =
    missing === null
      ? ""
      : {
          mode: "Choose Talk now or Schedule a time to continue.",
          dur: "Choose a length to continue.",
          mod: "Choose video or audio to continue.",
          day: "Choose a date and time to continue.",
          slot: "Choose a time to continue.",
        }[missing];

  // The chips: one per length, the chosen type's price or the length's
  // ("from" when its types differ), "Not offered" without an offer.
  const chips = lengths.map((minutes) => {
    const all = offered(minutes, null);
    const exact = type === null ? [] : offered(minutes, type);
    const prices = (exact.length > 0 ? exact : all).map((offer) => ({
      minor: offer.listedPriceMinor,
      currency: offer.currency,
    }));
    const value = lengthPriceText(prices);
    // DEV-001 release 6 staging fixes (P4; PROF T5 B1/B2): on Talk Now, a
    // length that doesn't fit now is "Schedule" when a time can be booked
    // for it (choosing it opens Schedule with the length kept), otherwise
    // "Not available now".
    const talk =
      isTalk && talkLengths !== null
        ? talkLengths.find((entry) => entry.minutes === minutes)
        : undefined;
    const later =
      all.length > 0 &&
      talk !== undefined &&
      !talk.fitsNow &&
      talk.schedulable &&
      schedule;
    const off =
      all.length === 0 || (talk !== undefined && !talk.fitsNow && !later);
    return {
      minutes,
      label: `${minutes} min`,
      value:
        all.length === 0
          ? "Not offered"
          : later
            ? "Schedule"
            : off
              ? "Not available now"
              : (value ?? ""),
      off,
      later,
      on: !off && !later && minutes === length,
    };
  });
  // The Talk Now note (PROF:346): which lengths are available now.
  const fitting = chips.filter(
    (chip) => isTalk && talkLengths !== null && !chip.off && !chip.later,
  );
  const laterChip = chips.find((chip) => chip.later) ?? null;
  const talkNote =
    !isTalk || talkLengths === null || fitting.length === chips.length
      ? null
      : fitting.length === 0
        ? `${name} isn’t available right now. Schedule a time instead.`
        : laterChip !== null
          ? `${fitting.map((chip) => chip.minutes).join(" or ")} minutes available now. Schedule ${laterChip.minutes} minutes for later.`
          : null;
  const lengthPrice =
    chosen !== null
      ? listPriceText(chosen.listedPriceMinor, chosen.currency)
      : length === null
        ? null
        : lengthPriceText(
            offered(length, null).map((offer) => ({
              minor: offer.listedPriceMinor,
              currency: offer.currency,
            })),
          );
  const typeOptions = types.map((modality) => {
    const available =
      length === null
        ? offers.some((offer) => offer.modality === modality)
        : offered(length, modality).length > 0;
    return {
      modality,
      label: modalityText(modality),
      hint: available
        ? typeHintOf(modality)
        : length === null
          ? `Not offered by ${name}`
          : `Not offered by ${name} for ${length} min`,
      available,
      on: modality === type,
    };
  });
  const offeredTypes = [...new Set(offers.map((offer) => offer.modality))];
  const typeHint =
    offeredTypes.length === 1
      ? `${modalityText(offeredTypes[0])} only — ${name} doesn’t offer ${
          types
            .filter((modality) => modality !== offeredTypes[0])
            .map((modality) => modalityText(modality).toLowerCase())
            .join(" or ") || "another type"
        }.`
      : offeredTypes.every(
            (modality) => /video/.test(modality) || isAudio(modality),
          )
        ? "Both happen in your browser. There’s no phone dial-in."
        : "Each type happens in your browser.";

  const typeName = type === null ? null : modalityText(type);
  const slotText =
    slot === null
      ? null
      : dualZoneText(slot, "slot-plain", zone, otherZone, name, "with-other");
  const sumMain = changing
    ? `${length ?? ""} min · ${typeName ?? ""} · fee unchanged`
    : tab === ""
      ? talkNow || schedule
        ? "Choose how you’d like to talk"
        : "Not taking requests right now"
      : length === null && typeName === null
        ? "Choose a length and type"
        : [
            length === null
              ? "Choose a length"
              : `${length} min${lengthPrice === null ? "" : ` · ${lengthPrice}`}`,
            typeName ?? "choose video or audio",
          ].join(" · ");
  const sumSub =
    tab === ""
      ? length !== null && lengthPrice !== null
        ? `Length chosen: ${length} min · ${lengthPrice}`
        : `Fees are set by ${name}`
      : isSched
        ? slotText !== null
          ? slotText
          : day !== null
            ? `${dayLabelOf(day)} · choose a time`
            : "Choose a date and time"
        : `Talk now · starts once ${name} accepts`;

  // Continue: the selection's fields for the tab's path and the choice.
  const pathFields =
    continuation.kind === "action" && tab !== ""
      ? continuation.fields[tab]
      : null;
  const [state, formAction] = useActionState<BookingContinueState, FormData>(
    async (previous, formData) =>
      continuation.kind === "action"
        ? continuation.action(previous, formData)
        : previous,
    { destination: null },
  );
  const reviewHref =
    continuation.kind === "time-change" && ready && slot !== null
      ? `/client/consultations/${continuation.consultationId}/reschedule?slot=${slotKeyOf(slot)}`
      : continuation.kind === "review" && ready && chosen !== null
        ? [
            `/client/requests/new?referral=${continuation.referralId}`,
            `option=${optionOf(chosen.modality, chosen.durationMinutes)}`,
            ...(isSched && slot !== null ? [`slot=${slotKeyOf(slot)}`] : []),
            `price=${priceKeyOf(chosen)}`,
          ].join("&")
        : null;

  // The month calendar of the shown month.
  const calendar = (() => {
    if (month === null) {
      return null;
    }
    const [year, monthNumber] = month.split("-").map(Number);
    const lead = civil(year, monthNumber, 1).getUTCDay();
    const total = civil(year, monthNumber + 1, 0).getUTCDate();
    return {
      title: `${MONTHS[monthNumber - 1]} ${year}`,
      lead,
      days: range(total).map((index) => {
        const date = index + 1;
        const key = `${month}-${String(date).padStart(2, "0")}`;
        const available = byDay.has(key);
        return {
          date,
          key,
          available,
          today: key === todayKey,
          selected: key === day,
        };
      }),
    };
  })();
  const monthIndex = month === null ? 0 : months.indexOf(month);
  const slotLabels = clockTextsOf(daySlots, zone);
  // DEV-001 release 6 staging fixes (owner direction 2026-12-07): each open
  // time's attorney time ("12:30 PM for {name}"), null when the zones match.
  const slotOthers = daySlots.map((start) =>
    counterpartPartText(start, zone, otherZone, name),
  );

  // With neither Talk Now nor an open time there is nothing to continue to: the
  // panel says so once, in its body, and offers no action bar.
  const nothingToBook = tab === "" && !talkNow && !schedule && !changing;
  const form = nothingToBook ? null : (
    <div className="pm2-rf">
      {footerNote}
      <div className="row l-g14">
        <div className="stack l-f1-minw0-g1">
          <span className="sm l-fw600-wsnowrap-ovhidden-toellipsis">
            {sumMain}
          </span>
          <span
            className="xs subtle l-wsnowrap-ovhidden-toellipsis"
            suppressHydrationWarning
          >
            {sumSub}
          </span>
        </div>
        {continuation.kind === "action" ? (
          <form action={formAction} className="rz-bp-continue">
            {(pathFields ?? []).map(([field, value]) => (
              <input key={field} type="hidden" name={field} value={value} />
            ))}
            {chosen === null ? null : (
              <>
                <input
                  type="hidden"
                  name="option"
                  value={optionOf(chosen.modality, chosen.durationMinutes)}
                />
                <input type="hidden" name="price" value={priceKeyOf(chosen)} />
              </>
            )}
            {isSched && slot !== null ? (
              <input type="hidden" name="slot" value={slotKeyOf(slot)} />
            ) : null}
            <FormSubmit
              className="btn btn-ink l-minw176"
              aria-disabled={ready ? undefined : true}
              aria-describedby="pm-need"
              pendingLabel="Continuing…"
              onClick={(event) => {
                if (!ready || pathFields === null) {
                  event.preventDefault();
                  setErr(true);
                }
              }}
            >
              {tab === "" ? "Continue" : "Continue to review"}
            </FormSubmit>
            <ActionDestination to={state.destination} />
          </form>
        ) : continuation.kind === "review" ||
          continuation.kind === "time-change" ? (
          <button
            type="button"
            className="btn btn-ink l-minw176"
            aria-disabled={ready ? undefined : true}
            aria-describedby="pm-need"
            aria-busy={pendingReview ? true : undefined}
            data-busy={pendingReview ? "" : undefined}
            onClick={() => {
              if (reviewHref === null) {
                setErr(true);
                return;
              }
              startReview(() => {
                router.push(reviewHref);
              });
            }}
          >
            Continue to review
          </button>
        ) : (
          <span className="btn btn-ink l-minw176" aria-disabled="true">
            {tab === "" ? "Continue" : "Continue to review"}
          </span>
        )}
      </div>
      {err && needText !== "" ? (
        <p className="xs rz-bp-need" id="pm-need" role="alert">
          {needText}
        </p>
      ) : null}
    </div>
  );

  return (
    <>
      <div className="pm2-rh">
        <div className="stack l-g2-pr48">
          <p className="h4 l-fs17">
            {changing && timeChange !== null
              ? timeChange.title
              : "Request a consultation"}
          </p>
          <p className="xs subtle">
            {changing && timeChange !== null
              ? timeChange.intro
              : `Nothing is booked until ${name} accepts.`}
          </p>
        </div>
        {!changing && (talkNow || schedule) ? (
          <div
            className="tabs l-mt12"
            role="tablist"
            aria-label={`How to talk with ${name}`}
          >
            {talkNow ? (
              <button
                type="button"
                role="tab"
                id="pm-tab-instant"
                className={isTalk ? "on" : undefined}
                aria-selected={isTalk}
                aria-controls="pm-panel"
                onClick={() => setTab("instant")}
              >
                <span>Talk now</span>
              </button>
            ) : null}
            {schedule ? (
              <button
                type="button"
                role="tab"
                id="pm-tab-scheduled"
                className={isSched ? "on" : undefined}
                aria-selected={isSched}
                aria-controls="pm-panel"
                onClick={() => setTab("scheduled")}
              >
                <span>Schedule</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div
        className="pm2-rb"
        id="pm-panel"
        role="tabpanel"
        aria-labelledby={tab === "" ? undefined : `pm-tab-${tab}`}
      >
        {changing && timeChange !== null && timeChange.notice !== null ? (
          <div className="pm-note rz-bp-note" role="status">
            <InfoIcon />
            <span className="l-f1">{timeChange.notice}</span>
          </div>
        ) : null}
        {blocked !== null && tab !== initial.tab ? (
          <div className="pm-note rz-bp-note" role="status">
            <InfoIcon />
            <span className="l-f1">{blocked}</span>
          </div>
        ) : null}
        {tab === "" ? (
          <>
            {talkNow || schedule ? (
              <>
                <p className="sm l-fw600">How would you like to talk?</p>
                <div className="stack l-g8-mt10">
                  {talkNow ? (
                    <button
                      type="button"
                      className="choice"
                      onClick={() => setTab("instant")}
                    >
                      <span className="ci l-bge9f6ee">
                        <span className="dot" />
                      </span>
                      <span className="stack l-g2-f1">
                        <span className="sm l-fw600">Talk now</span>
                        <span className="xs subtle">
                          {`${name} is available now. You’ll meet once they accept.`}
                        </span>
                      </span>
                      <ChevronIcon />
                    </button>
                  ) : null}
                  {schedule ? (
                    <button
                      type="button"
                      className="choice"
                      onClick={() => setTab("scheduled")}
                    >
                      <span className="ci">
                        <CalendarIcon />
                      </span>
                      <span className="stack l-g2-f1">
                        <span className="sm l-fw600">Schedule a time</span>
                        <span className="xs subtle" suppressHydrationWarning>
                          {nextOpening === null
                            ? "Choose one of the open times"
                            : `Next opening · ${dualZoneText(nextOpening, "slot", zone, otherZone, name, "with-other")}`}
                        </span>
                      </span>
                      <ChevronIcon />
                    </button>
                  ) : null}
                </div>
              </>
            ) : (
              <div className="well l-p16-18-r12">
                <p className="sm l-fw600">Not taking requests right now</p>
                <p className="xs subtle l-mt4">
                  {`${name} has no open times and isn’t available to talk now. You can save this profile or browse other attorneys.`}
                </p>
              </div>
            )}
            <p className="lbl-sm l-mt22">{`Lengths and fees · set by ${name}`}</p>
            <div className="stack divide l-mt6">
              {chips.map((chip) => (
                <div className="row between l-p9-0" key={chip.minutes}>
                  <span className={chip.off ? "sm subtle" : "sm"}>
                    <span>{chip.label}</span>
                    {chip.minutes === length ? (
                      <span className="tag rz-bp-picked">Your choice</span>
                    ) : null}
                  </span>
                  <span
                    className={
                      chip.off ? "sm num l-fw600 subtle" : "sm num l-fw600"
                    }
                  >
                    {chip.value}
                  </span>
                </div>
              ))}
            </div>
            <p className="xs subtle l-mt8">
              {offeredTypes.length === 0
                ? "No consultation types are offered yet."
                : offeredTypes
                    .map((modality, index) =>
                      index === 0
                        ? modalityText(modality)
                        : modalityText(modality).toLowerCase(),
                    )
                    .join(" or ")}
            </p>
          </>
        ) : changing && timeChange !== null ? (
          // The time change keeps the Booking's length and type (fee
          // unchanged; MAIN:4458): shown, never chosen.
          <div className="well l-p16-18-r12">
            <p className="sm l-fw600">{`${length ?? ""} min · ${typeName ?? ""}`}</p>
            <p className="xs subtle l-mt4">{timeChange.keptNote}</p>
          </div>
        ) : null}
        {tab === "" ? null : (
          <>
            {changing ? null : (
              <>
                <div className="row between">
                  <p
                    className={
                      err && missing === "dur"
                        ? "sm l-fw600 need"
                        : "sm l-fw600"
                    }
                  >
                    Length
                  </p>
                  <span className="xs subtle">
                    {length === null || lengthPrice === null
                      ? "Choose one"
                      : `Selected · ${lengthPrice}`}
                  </span>
                </div>
                <div
                  className="dur cmp"
                  role="radiogroup"
                  aria-label="Consultation length"
                >
                  {chips.map((chip) => (
                    <button
                      type="button"
                      role="radio"
                      key={chip.minutes}
                      className={
                        chip.off ? "dopt off" : chip.on ? "dopt on" : "dopt"
                      }
                      aria-checked={chip.on}
                      aria-disabled={chip.off}
                      onClick={() => {
                        if (chip.later) {
                          setTab("scheduled");
                        }
                        pickLength(chip.minutes);
                      }}
                    >
                      <span className="tx">
                        <span className="dl">{chip.label}</span>
                        <span className="dv">{chip.value}</span>
                      </span>
                      <span className="rd" aria-hidden="true">
                        <CheckIcon />
                      </span>
                    </button>
                  ))}
                </div>
                {talkNote === null ? null : (
                  <p className="xs subtle l-mt14" role="status">
                    {talkNote}
                  </p>
                )}
                <p
                  className={
                    err && missing === "mod"
                      ? "sm l-fw600 l-mt18 need"
                      : "sm l-fw600 l-mt18"
                  }
                >
                  Type
                </p>
                <div
                  className="fmt"
                  role="radiogroup"
                  aria-label="Consultation type"
                >
                  {typeOptions.map((option) => (
                    <button
                      type="button"
                      role="radio"
                      key={option.modality}
                      className={option.on ? "on" : undefined}
                      aria-checked={option.on}
                      aria-disabled={!option.available}
                      title={option.hint}
                      onClick={() => {
                        if (option.available) {
                          pickType(option.modality);
                        }
                      }}
                    >
                      <span className="rdo" aria-hidden="true" />
                      {isAudio(option.modality) ? <AudioIcon /> : <VideoIcon />}
                      <span>{option.label}</span>
                    </button>
                  ))}
                </div>
                <p className="xs subtle fmt-hint l-mt6">{typeHint}</p>
              </>
            )}
            {isTalk ? (
              <div className="well l-mt20-p14-16-r12">
                <p className="sm row l-g8-fw600">
                  <span className="dot" />
                  <span>{`${name} is available now`}</span>
                </p>
                <p className="xs subtle l-mt4">
                  {`When you send, ${name} can accept or decline. Once your payment is checked, ${name} has a few minutes to respond. You’ll meet in your browser once accepted.`}
                </p>
              </div>
            ) : (
              <>
                <div className="row between l-mt20-g10">
                  <p
                    className={
                      err && (missing === "day" || missing === "slot")
                        ? "sm l-fw600 need"
                        : "sm l-fw600"
                    }
                  >
                    Date and time
                  </p>
                  <span className="xs subtle row rz-bp-zone">
                    <ClockIcon />
                    <span
                      className="l-wsnowrap-ovhidden-toellipsis"
                      suppressHydrationWarning
                    >
                      {zoneLabel}
                    </span>
                  </span>
                </div>
                <div className="m4-pcal l-dgrid-colsauto-mm0-1fr-g16-mt10">
                  <div>
                    <div className="row between l-mb6">
                      <span className="sm l-fw600" suppressHydrationWarning>
                        {calendar?.title ?? ""}
                      </span>
                      <span className="row rz-bp-arrows">
                        <button
                          type="button"
                          className="xbtn"
                          aria-label="Previous month"
                          aria-disabled={monthIndex <= 0}
                          onClick={() => {
                            if (monthIndex > 0) {
                              setShownMonth(months[monthIndex - 1]);
                            }
                          }}
                        >
                          <ArrowIcon back />
                        </button>
                        <button
                          type="button"
                          className="xbtn"
                          aria-label="Next month"
                          aria-disabled={monthIndex >= months.length - 1}
                          onClick={() => {
                            if (monthIndex < months.length - 1) {
                              setShownMonth(months[monthIndex + 1]);
                            }
                          }}
                        >
                          <ArrowIcon back={false} />
                        </button>
                      </span>
                    </div>
                    <div className="cal cmp">
                      {WEEKDAYS.map((weekday, index) => (
                        <span className="wd" aria-hidden="true" key={index}>
                          {weekday}
                        </span>
                      ))}
                      {range(calendar?.lead ?? 0).map((index) => (
                        <span aria-hidden="true" key={`lead-${index}`} />
                      ))}
                      {(calendar?.days ?? []).map((cell) => (
                        <button
                          type="button"
                          key={cell.key}
                          className={[
                            "d",
                            cell.available ? "av" : "",
                            cell.today ? "today" : "",
                            cell.selected ? "sel" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          aria-label={`${cell.available ? "Open times" : "No open times"}, ${dayLabelOf(cell.key)}`}
                          aria-pressed={cell.selected}
                          aria-disabled={!cell.available}
                          onClick={() => pickDay(cell.key)}
                        >
                          {cell.date}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="stack l-minw0-bl1-solid-line-pl14">
                    <p className="xs l-fw600-cink-2-lh30-mb4">
                      {day === null ? "Open times" : dayTitleOf(day)}
                    </p>
                    {length === null ? (
                      <p className="xs subtle">
                        Choose a length first — open times depend on it.
                      </p>
                    ) : entry === null || entry.status === "loading" ? (
                      <p className="xs subtle rz-bp-loading" role="status">
                        Loading open times…
                      </p>
                    ) : entry.status === "unavailable" ? (
                      <p className="xs subtle" role="status">
                        Open times can’t be shown right now.{" "}
                        <button
                          type="button"
                          className="link xs"
                          onClick={retryStarts}
                        >
                          Try again
                        </button>
                      </p>
                    ) : byDay.size === 0 ? (
                      <p className="xs subtle">
                        {`No open times this month for ${length} min.`}
                        {monthIndex < months.length - 1
                          ? " Try the next month."
                          : null}
                      </p>
                    ) : day === null ? (
                      <p className="xs subtle">Choose a highlighted date.</p>
                    ) : (
                      <div
                        className="slotcol"
                        role="radiogroup"
                        aria-label="Open times"
                      >
                        {daySlots.map((start, index) => (
                          <button
                            type="button"
                            role="radio"
                            key={start}
                            className={[
                              "slot",
                              start === slot ? "on" : "",
                              slotOthers[index] === null ? "" : "rz-bp-dz",
                            ]
                              .filter(Boolean)
                              .join(" ")}
                            aria-checked={start === slot}
                            onClick={() => {
                              setErr(false);
                              setSlot(start);
                              setSlotNote(null);
                            }}
                          >
                            <time dateTime={start}>{slotLabels[index]}</time>
                            {slotOthers[index] === null ? null : (
                              <span className="rz-bp-dzo">
                                {slotOthers[index]}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                {slotNote === null ? null : (
                  <p className="xs rz-bp-slotnote" role="status">
                    {slotNote}
                  </p>
                )}
                <p className="xs subtle l-mt14">
                  {changing && timeChange !== null ? (
                    timeChange.holdNote
                  ) : (
                    <>
                      {`The time you choose is held while ${name} reviews your request. It’s confirmed only if they accept.`}{" "}
                      {holdPeriodText(holdPeriod)}
                    </>
                  )}
                </p>
              </>
            )}
          </>
        )}
      </div>
      {form}
    </>
  );
}
