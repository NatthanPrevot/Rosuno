"use client";

// The attorney card's length choice and actions (DEV-001 release 6, pass
// 17b; AttorneyCard.dc.html 39-52 and its logic 69-109: the reference's
// `div.dur[role=radiogroup] > button.dopt[role=radio]` with its `.rd` check,
// `.on` and `.off` states, and exactly two actions, or "View profile" alone).
//
// Presentation only. The length chosen is this card's own state; the
// actions are links to the attorney's profile, whose booking panel opens on
// the tab chosen (book=instant or book=scheduled) with the length chosen
// carried (length=<minutes>), so a visitor always chooses the type, the date
// and the time in the panel and is never sent straight to sign-in. The
// lengths, prices and the attorney's state are the server's own (the card's
// public facts). In the attorney's own preview nothing is a link or a
// control.

import { useState } from "react";

import { AppLink } from "./app-link.tsx";

export type CardLength = {
  readonly minutes: number;
  // The listed price ("$90", "from $75"), "Not offered", or (DEV-001
  // release 6 staging fixes, P4 4.3: an attorney available now) "Schedule"
  // or "Not available now".
  readonly value: string;
  readonly off: boolean;
  // DEV-001 release 6 staging fixes (P4 4.3): a length that fits no Talk
  // Now right now but can be scheduled; choosing it makes the action
  // "Schedule" with that length kept.
  readonly schedule?: boolean;
};

// "now": Talk now and View profile; "schedule": Schedule and View profile;
// "off": View profile alone (not taking bookings right now).
export type CardStatus = "now" | "schedule" | "off";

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

function CalendarIcon() {
  return (
    <svg
      width="15"
      height="15"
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

// The profile address with the panel's tab and the length chosen.
export function cardActionHref(
  profileHref: string,
  book: "instant" | "scheduled" | null,
  length: number | null,
): string {
  const join = profileHref.includes("?") ? "&" : "?";
  const parts = [
    ...(book === null ? [] : [`book=${book}`]),
    ...(length === null ? [] : [`length=${length}`]),
  ];
  return parts.length === 0
    ? profileHref
    : `${profileHref}${join}${parts.join("&")}`;
}

export function AttorneyCardChoice({
  name,
  lengths,
  status,
  profileHref,
  interactive = true,
}: {
  readonly name: string;
  readonly lengths: readonly CardLength[];
  readonly status: CardStatus;
  readonly profileHref: string;
  // false in the attorney's own preview.
  readonly interactive?: boolean;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const chosen =
    selected !== null &&
    lengths.some((length) => length.minutes === selected && !length.off)
      ? selected
      : null;
  const scheduleChosen =
    chosen !== null &&
    lengths.some((length) => length.minutes === chosen && length.schedule);
  const main =
    status === "now" && !scheduleChosen
      ? {
          href: cardActionHref(profileHref, "instant", chosen),
          label: (
            <>
              <span className="dot l-bg3ddc84" />
              Talk now
            </>
          ),
        }
      : status === "schedule" || scheduleChosen
        ? {
            href: cardActionHref(profileHref, "scheduled", chosen),
            label: (
              <>
                <CalendarIcon />
                Schedule
              </>
            ),
          }
        : null;
  const profile = cardActionHref(profileHref, null, chosen);
  return (
    <>
      {lengths.length === 0 ? null : (
        <div
          className="dur"
          role="radiogroup"
          aria-label={`Consultation length for ${name}`}
        >
          {lengths.map((length) => {
            const on = !length.off && length.minutes === chosen;
            return (
              <button
                type="button"
                role="radio"
                key={length.minutes}
                className={length.off ? "dopt off" : on ? "dopt on" : "dopt"}
                aria-checked={on}
                aria-disabled={length.off || !interactive}
                data-len={`${length.minutes} min`}
                onClick={() => {
                  if (!length.off && interactive) {
                    setSelected(length.minutes);
                  }
                }}
              >
                <span className="tx">
                  <span className="dl">{`${length.minutes} min`}</span>
                  <span className="dv">{length.value}</span>
                </span>
                <span className="rd" aria-hidden="true">
                  <CheckIcon />
                </span>
              </button>
            );
          })}
        </div>
      )}
      <div className={main === null ? "acts one" : "acts"}>
        {main === null ? null : interactive ? (
          <AppLink className="btn btn-ink" href={main.href}>
            {main.label}
          </AppLink>
        ) : (
          <span className="btn btn-ink" aria-disabled="true">
            {main.label}
          </span>
        )}
        {interactive ? (
          <AppLink
            className={main === null ? "btn btn-ink" : "btn btn-line"}
            href={profile}
          >
            View profile
          </AppLink>
        ) : (
          <span
            className={main === null ? "btn btn-ink" : "btn btn-line"}
            aria-disabled="true"
          >
            View profile
          </span>
        )}
      </div>
    </>
  );
}
