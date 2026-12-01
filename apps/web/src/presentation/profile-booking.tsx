"use client";

// The profile's booking panel form (DEV-001 pass 10; PASS3 C-PROF-1 and
// C-PROF-2; Profile.dc.html 135-198: Length, Type, the month calendar and
// the footer summary with Continue).
//
// A plain first-party GET of the selection page. It carries the selection's
// own checked fields (hidden, from the server), the request path of the tab,
// one of the attorney's public offers as the Review page's option value
// ("option") and, for Schedule, an optional calendar date ("day"). The
// selection page checks every value again, the selection records only its
// own fields, and the Review page offers only the options the database
// prices there and the start times the database derives: nothing here holds,
// books or prices anything. The summary only repeats the choices made; with
// script it follows each choice.
//
// DEV-001 release 4 (pass 14b): the attorney's own Client preview shows the
// same panel with nothing to submit (preview): no address, no fields, and
// "Continue to review" shown but inert.

import { useState, type ChangeEvent } from "react";

import { AppForm } from "./app-link.tsx";
import { calendarDayTitle, WindowCalendar } from "./slot-calendar.tsx";

export type BookingOption = {
  // The Review page's option value ("modality-duration").
  readonly value: string;
  // The length's own words ("30 min"), the type's and the listed price's.
  readonly length: string;
  readonly type: string;
  readonly price: string;
};

export type BookingWindow = { readonly start: string; readonly end: string };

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

export function ProfileBookingForm({
  action,
  fields,
  path,
  name,
  options,
  windows,
  preview = false,
}: {
  // The selection page (a fixed first-party path).
  readonly action: string;
  // The selection's own checked fields, in their canonical order.
  readonly fields: readonly (readonly [string, string])[];
  readonly path: "instant" | "scheduled";
  // The attorney's display name, for the design's sentences (DEV-001 pass
  // 15c: as recorded, never its first word).
  readonly name: string;
  readonly options: readonly BookingOption[];
  // The attorney's open windows (Schedule only).
  readonly windows: readonly BookingWindow[];
  // DEV-001 release 4: the attorney's own preview (nothing is submitted).
  readonly preview?: boolean;
}) {
  const [option, setOption] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const follow = (event: ChangeEvent<HTMLFormElement>) => {
    const target = event.target as unknown as HTMLInputElement;
    if (target.type !== "radio") {
      return;
    }
    if (target.name === "option") {
      setOption(target.value);
    } else if (target.name === "day") {
      setDay(target.value);
    }
  };
  const chosen = options.find((entry) => entry.value === option) ?? null;
  const types = new Set(options.map((entry) => entry.type));
  const oneType = types.size === 1 ? options[0].type : null;
  const summary =
    chosen === null
      ? options.length === 0
        ? "Lengths and fees are not shown yet"
        : "Choose a length and type"
      : `${chosen.length} · ${chosen.price} · ${chosen.type}`;
  const detail =
    path === "instant"
      ? `Talk now · starts once ${name} accepts`
      : day === null
        ? "Date and time chosen when you review"
        : `${calendarDayTitle(day) ?? day} · time chosen when you review`;
  // DEV-001 release 6 (pass 17a): Continue opens the selection page with the
  // App Router (AppForm), still a plain GET without script; the preview has
  // nothing to submit.
  const panel = (
    <>
      {fields.map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <div className="pm2-rb" id="pm-panel">
        {options.length === 0 ? (
          <p className="sm muted">
            {`${name}’s lengths and fees aren’t shown yet. You can still continue; the review shows what can be requested.`}
          </p>
        ) : (
          <>
            <div className="row between">
              <p className="sm l-fw600">Length</p>
              <span className="xs subtle">
                {chosen === null ? "Choose one" : `Selected · ${chosen.price}`}
              </span>
            </div>
            <div
              className="dur cmp"
              role="radiogroup"
              aria-label="Consultation length"
            >
              {options.map((entry) => (
                <label className="dopt" key={entry.value}>
                  <input
                    className="sr-only"
                    type="radio"
                    name="option"
                    value={entry.value}
                    required
                  />
                  <span className="tx">
                    <span className="dl">
                      {oneType === null
                        ? `${entry.length} · ${entry.type}`
                        : entry.length}
                    </span>
                    <span className="dv">{entry.price}</span>
                  </span>
                  <span className="rd" aria-hidden="true">
                    <CheckIcon />
                  </span>
                </label>
              ))}
            </div>
            <p className="sm l-fw600 l-mt18">Type</p>
            <div className="fmt">
              {oneType === null ? (
                <p className="xs subtle rz-book-types">
                  Each length above names its type.
                </p>
              ) : (
                <span className="rz-book-type on">
                  <span className="rdo" aria-hidden="true" />
                  <span>{oneType}</span>
                </span>
              )}
            </div>
          </>
        )}
        {path === "instant" ? (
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
            <WindowCalendar heading="Date and time" windows={windows} />
            <p className="xs subtle l-mt14">
              {`The time you choose is held while ${name} reviews your request. It’s confirmed only if they accept.`}{" "}
              <span className="ph">[Hold period — per policy]</span>
            </p>
          </>
        )}
      </div>
      <div className="pm2-rf">
        <div className="row l-g14">
          <div className="stack l-f1-minw0-g1">
            <span className="sm l-fw600-wsnowrap-ovhidden-toellipsis">
              {summary}
            </span>
            <span className="xs subtle l-wsnowrap-ovhidden-toellipsis">
              {detail}
            </span>
          </div>
          {preview ? (
            <span className="btn btn-ink l-minw176" aria-disabled="true">
              Continue to review
            </span>
          ) : (
            <button className="btn btn-ink l-minw176" type="submit">
              Continue to review
            </button>
          )}
        </div>
      </div>
    </>
  );
  return preview ? (
    <form
      className="rz-book"
      method="get"
      onChange={follow}
      onSubmit={(event) => event.preventDefault()}
      aria-label={`Request a consultation with ${name}`}
    >
      {panel}
    </form>
  ) : (
    <AppForm
      className="rz-book"
      action={action}
      onChange={follow}
      aria-label={`Request a consultation with ${name}`}
      scroll
    >
      {panel}
    </AppForm>
  );
}
