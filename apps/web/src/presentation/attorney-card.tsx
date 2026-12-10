// The attorney card of the owner's UI/UX design (AttorneyCard: portrait
// first, details below), bound to one public directory entry.
//
// Presentation only. Every value is the caller's: the database's own public
// directory answer and the fixed first-party links built from it. The
// portrait area shows the attorney's initials, or (DEV-001 pass 5, Feature
// 4) the attorney's own published profile photo when the page has its
// address from the public photo read. The availability wording is the
// directory's own (discovery labels).
//
// DEV-001 release 6 (pass 17b; the owner's directive: "Restore the exact
// established visual presentation from AttorneyCard.dc.html ... The
// directory card, homepage card and profile preview should use shared
// canonical components"): the reference card, shared unchanged by Home,
// Browse and the attorney's own preview. Its information hierarchy is the
// reference's: the name, the practice area, the focus line (DEV-001 release
// 6, pass 17b2: the specializations the attorney holds in that approved
// practice area, from the database's card read, joined as the reference
// joins them; omitted when none is held; the headline is no longer drawn on
// the card, as in the reference), then the published
// reviews' rating (only where published reviews exist: the database's own
// count and average), the years in practice, "Licensed in" the jurisdiction
// (the reference's scales icon) and each offered type; then one chip per
// length (the jurisdiction's lengths: the listed price as "$90", "from $X"
// when its types are priced differently, "Not offered" otherwise) as the
// reference's radio group, and the reference's actions (AttorneyCardChoice:
// Talk now or Schedule with View profile, each opening the profile's booking
// panel with the chosen length; View profile alone when nothing can be
// booked). Booking readiness, not listing, decides the state: "Available
// now" only for an attorney available now with an offer, "Next opening"
// only with a bookable start (the database's first bookable start), and
// otherwise "Not taking bookings right now" with no bookable action.
// Unavailable information is omitted, never invented. Nothing writes an
// inline style.

import type { ReactNode } from "react";

import {
  AttorneyCardChoice,
  type CardStatus,
} from "./attorney-card-choice.tsx";
import { AttorneyPortrait } from "./attorney-portrait.tsx";
import { AppLink } from "./app-link.tsx";
import { firstNameOf } from "./consultation-labels.ts";
import { AVAILABLE_NOW } from "./discovery-labels.ts";
import { CounterpartTime } from "./dual-zone.tsx";
import { LocalTime } from "./local-time.tsx";
import { FOCUS_AREAS_LABEL, FOCUS_AREAS_NOTE } from "./practice-area-labels.ts";
import { lengthPriceText, modalityText } from "./request-labels.ts";

// DEV-001 pass 6: one listed attorney's public offers and next opening
// (DEV-001 release 6: the first bookable start).
export type AttorneyCardDetails = {
  readonly nextWindowStart: string | null;
  readonly offers: readonly {
    readonly modality: string;
    readonly durationMinutes: number;
    readonly listedPriceMinor: number;
    readonly currency: string;
  }[];
  // DEV-001 release 6 (pass 17b2): the approved practice areas with the
  // specializations held, when read.
  readonly focus?: readonly AttorneyCardFocus[];
  // DEV-001 release 6 staging fixes (P4 4.3; public_attorney_talk_now_lengths,
  // read for an attorney available now): per length, whether it fits a Talk
  // Now now and whether a start can be scheduled; null when not read.
  readonly talkLengths?: readonly AttorneyCardTalkLength[] | null;
  // DEV-001 release 6 staging fixes (owner direction 2026-12-07): the
  // attorney's scheduling zone name (public_directory_card_details); the
  // next opening is also shown in the attorney's time when it differs from
  // the viewer's. Null or absent: the viewer's time alone, as before.
  readonly schedulingZone?: string | null;
};

export type AttorneyCardTalkLength = {
  readonly minutes: number;
  readonly fitsNow: boolean;
  readonly schedulable: boolean;
};

// DEV-001 release 6 staging fixes (P4 4.3; the profile's PROF T5 chips):
// under "Available now", a length that fits no full consultation now reads
// "Schedule" when a start can be booked, else "Not available now".
export const CARD_SCHEDULE_CHIP = "Schedule";
export const CARD_NOT_NOW_CHIP = "Not available now";

// DEV-001 release 6 (pass 17b2): one approved practice area of the card's
// focus and the specializations held in it.
export type AttorneyCardFocus = {
  readonly practiceArea: string;
  readonly specializations: readonly string[];
};

// DEV-001 release 6 (pass 17b): the published reviews' count and average.
export type AttorneyCardRating = {
  readonly count: number;
  readonly average: number;
};

export type AttorneyCardEntry = {
  readonly attorneyId: string;
  readonly displayName: string;
  readonly headline: string | null;
  readonly yearsExperience: number | null;
  readonly practiceAreas: readonly string[];
  readonly availableNow: boolean;
  readonly scheduledAvailability: boolean;
};

type AttorneyCardProps = {
  readonly entry: AttorneyCardEntry;
  // The jurisdiction the visitor chose; its name is the licensing line.
  readonly jurisdictionName: string;
  readonly profileHref: string;
  // DEV-001 pass 5: the photo route's address of the attorney's published
  // profile photo, when there is one.
  readonly photoUrl?: string | null;
  // DEV-001 pass 6: the page's card facts for this attorney, when read.
  readonly details?: AttorneyCardDetails | null;
  // DEV-001 hosted E2E r116 O-d: the legal issue the list is filtered to;
  // the card names it when the attorney practises it (else their first).
  readonly filteredArea?: string | null;
  // DEV-001 release 6 (pass 17b): the jurisdiction's lengths (minutes), the
  // chips' columns; without them, the attorney's offered lengths.
  readonly lengths?: readonly number[] | null;
  // DEV-001 release 6 (pass 17b): the published reviews' rating, if any.
  readonly rating?: AttorneyCardRating | null;
  // DEV-001 release 6 (pass 17b2): the focus to draw instead of the card
  // read's (the attorney's own preview, from their approved areas).
  readonly focus?: readonly AttorneyCardFocus[] | null;
  // false in the attorney's own preview: nothing is a link or a control.
  readonly interactive?: boolean;
  // DEV-001 release 6 (pass 18a): the attorney's own preview draws a photo
  // chosen but not saved yet (a private canvas) in place of the portrait.
  readonly portrait?: ReactNode;
  // DEV-001 (Saved attorneys): the bookmark control for a signed-in client
  // (or a sign-in link for a visitor), drawn in the portrait's corner; none
  // in the attorney's own preview.
  readonly bookmark?: ReactNode;
};

// The practice area a card names: the list's filtered legal issue when the
// attorney practises it, else the attorney's first; null without any.
export function cardAreaOf(
  practiceAreas: readonly string[],
  filteredArea: string | null,
): string | null {
  return filteredArea !== null && practiceAreas.includes(filteredArea)
    ? filteredArea
    : (practiceAreas[0] ?? null);
}

// DEV-001 release 6 (pass 17b2): the card's focus line, the specializations
// held in the practice area the card names, in the read's order, joined as
// the reference joins them ("Security deposits · Evictions"); null when the
// card names no area or none is held there.
export function cardFocusOf(
  area: string | null,
  focus: readonly AttorneyCardFocus[] | null,
): string | null {
  if (area === null || focus === null) {
    return null;
  }
  const names =
    focus.find((entry) => entry.practiceArea === area)?.specializations ?? [];
  return names.length === 0 ? null : names.join(" · ");
}

// The offered types in the database's own order, each once.
export function offeredModalities(
  details: AttorneyCardDetails | null,
): readonly string[] {
  return [...new Set((details?.offers ?? []).map((offer) => offer.modality))];
}

// DEV-001 release 6 (pass 17b; owner decision: one chip per length, the type
// chosen separately): each length (the jurisdiction's, with every offered
// one, ascending) with its listed price ("from" the lowest when its types
// differ) or "Not offered".
// DEV-001 release 6 staging fixes (P4 4.3): for an attorney available now
// ("now") with the Talk Now lengths read, each offered length that fits now
// keeps its price; one that only can be scheduled reads "Schedule"; one that
// neither fits nor can be scheduled reads "Not available now" (disabled).
export function cardLengthsOf(
  details: AttorneyCardDetails | null,
  lengths: readonly number[] | null,
  status: CardStatus | null = null,
): readonly {
  readonly minutes: number;
  readonly value: string;
  readonly off: boolean;
  readonly schedule?: boolean;
}[] {
  const talk = status === "now" ? (details?.talkLengths ?? null) : null;
  const offers = details?.offers ?? [];
  const all = [
    ...new Set([
      ...(lengths ?? []),
      ...offers.map((offer) => offer.durationMinutes),
    ]),
  ].sort((a, b) => a - b);
  return all.map((minutes) => {
    const value = lengthPriceText(
      offers
        .filter((offer) => offer.durationMinutes === minutes)
        .map((offer) => ({
          minor: offer.listedPriceMinor,
          currency: offer.currency,
        })),
    );
    if (value !== null && talk !== null) {
      const length = talk.find((entry) => entry.minutes === minutes);
      if (length === undefined || !length.fitsNow) {
        return length !== undefined && length.schedulable
          ? Object.freeze({
              minutes,
              value: CARD_SCHEDULE_CHIP,
              off: false,
              schedule: true,
            })
          : Object.freeze({ minutes, value: CARD_NOT_NOW_CHIP, off: true });
      }
    }
    return Object.freeze({
      minutes,
      value: value ?? "Not offered",
      off: value === null,
    });
  });
}

// DEV-001 release 6 (pass 17b): booking readiness, not listing.
export function cardStatusOf(
  entry: Pick<AttorneyCardEntry, "availableNow">,
  details: AttorneyCardDetails | null,
): CardStatus {
  const offered = (details?.offers.length ?? 0) > 0;
  if (entry.availableNow && offered) {
    return "now";
  }
  return offered && (details?.nextWindowStart ?? null) !== null
    ? "schedule"
    : "off";
}

function CameraIcon() {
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

function PhoneIcon() {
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
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </svg>
  );
}

export function AttorneyCard({
  entry,
  jurisdictionName,
  profileHref,
  photoUrl = null,
  details = null,
  filteredArea = null,
  lengths = null,
  rating = null,
  focus = null,
  interactive = true,
  portrait: chosen = null,
  bookmark = null,
}: AttorneyCardProps) {
  const area = cardAreaOf(entry.practiceAreas, filteredArea);
  const focusLine = cardFocusOf(area, focus ?? details?.focus ?? null);
  const status = cardStatusOf(entry, details);
  const next = details?.nextWindowStart ?? null;
  const portrait = (
    <>
      {chosen ?? (
        <AttorneyPortrait name={entry.displayName} photoUrl={photoUrl} />
      )}
      {status === "now" ? (
        <span className="status now">
          <span className="dot" />
          {AVAILABLE_NOW}
        </span>
      ) : status === "schedule" && next !== null ? (
        <span className="status">
          <CalendarIcon />
          Next opening
          <span className="t">
            <LocalTime at={next} style="slot-short" />
          </span>
        </span>
      ) : (
        <span className="status l-cmuted">
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="8" />
            <path d="M8 12h8" />
          </svg>
          Not taking bookings right now
        </span>
      )}
    </>
  );
  return (
    <article
      className="rz acard"
      data-rz="directory.card"
      aria-label={entry.displayName}
    >
      {interactive ? bookmark : null}
      {interactive ? (
        <AppLink
          className="portrait rz-portrait"
          href={profileHref}
          tabIndex={-1}
        >
          {portrait}
        </AppLink>
      ) : (
        <div className="portrait rz-portrait">{portrait}</div>
      )}
      <div className="bd">
        <h3 className="name">
          {interactive ? (
            <AppLink href={profileHref}>{entry.displayName}</AppLink>
          ) : (
            entry.displayName
          )}
        </h3>
        {area === null ? null : <p className="area">{area}</p>}
        {/* The rating again, beside the name, for the phone layout only
            (hidden on larger screens, where the facts list shows it). */}
        {rating === null || rating.count < 1 ? null : (
          <p className="mrate">
            <svg
              className="star"
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="m12 2.8 2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z" />
            </svg>{" "}
            <b>{rating.average.toFixed(1)}</b>
            {` · ${rating.count} ${rating.count === 1 ? "review" : "reviews"}`}
          </p>
        )}
        {/* DEV-001 release 6 (pass 18g; owner decision #56): focus areas
            the attorney chose, never a verified certification. */}
        {focusLine === null ? null : (
          <p
            className="spec"
            title={`${FOCUS_AREAS_LABEL}: ${focusLine}. ${FOCUS_AREAS_NOTE}`}
          >
            {`${FOCUS_AREAS_LABEL}: ${focusLine}`}
          </p>
        )}
        <div className="info">
          {rating === null || rating.count < 1 ? null : (
            <span className="i">
              <svg
                className="star"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="m12 2.8 2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z" />
              </svg>
              <span>
                <b>{rating.average.toFixed(1)}</b>
                {` · ${rating.count} ${rating.count === 1 ? "review" : "reviews"}`}
              </span>
            </span>
          )}
          {entry.yearsExperience === null ? null : (
            <span className="i">
              <svg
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
                <rect x="3" y="7" width="18" height="13" rx="2.5" />
                <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12.5h18" />
              </svg>
              <span>
                {entry.yearsExperience === 1
                  ? "1 year’s experience"
                  : `${entry.yearsExperience} years’ experience`}
              </span>
            </span>
          )}
          {/* DEV-001 release 6 staging fixes (owner direction 2026-12-07):
              the next opening in the attorney's own time, only when their
              scheduling zone differs from the viewer's at that time. */}
          {status === "schedule" && next !== null ? (
            <CounterpartTime
              at={next}
              otherZone={details?.schedulingZone ?? null}
              otherName={firstNameOf(entry.displayName) ?? entry.displayName}
              item={{ className: "i", prefix: "Next opening · " }}
            />
          ) : null}
          <span className="i">
            <svg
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
              <path d="M12 3v18M8 21h8M5 7h14M5 7l-2.5 6a3 3 0 0 0 5 0zM19 7l-2.5 6a3 3 0 0 0 5 0z" />
            </svg>
            <span>Licensed in {jurisdictionName}</span>
          </span>
          {offeredModalities(details).map((modality) => (
            <span className="i cux-tyi" key={modality}>
              {/audio|phone/.test(modality) ? <PhoneIcon /> : <CameraIcon />}
              <span>{modalityText(modality)}</span>
            </span>
          ))}
        </div>
        <AttorneyCardChoice
          name={entry.displayName}
          lengths={cardLengthsOf(details, lengths, status)}
          status={status}
          profileHref={profileHref}
          interactive={interactive}
        />
      </div>
    </article>
  );
}
