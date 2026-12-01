// The attorney card of the owner's UI/UX design (AttorneyCard: portrait
// first, details below), bound to one public directory entry.
//
// Presentation only. Every value is the caller's: the database's own public
// directory answer and the fixed first-party links built from it. No figure
// the directory does not answer (rating, review count, price) is shown. The
// portrait area shows the attorney's initials, or (DEV-001 pass 5, Feature 4)
// the attorney's own published profile photo when the page has its address
// from the public photo read. The availability wording is the directory's
// own (discovery labels). DEV-001 pass 6: with the page's card facts (the
// public offers and the first offered window, one batched public read), the
// card shows each offered type, each offered length with its listed price
// (the design's length chips; not a control: the length is chosen at
// Review) and the next opening; nothing compares or ranks a price.

import { AppLink } from "./app-link.tsx";
import { AttorneyPortrait } from "./attorney-portrait.tsx";
import {
  AVAILABLE_NOW,
  NO_AVAILABILITY_SHOWN,
  SCHEDULED_AVAILABILITY,
} from "./discovery-labels.ts";
import { LocalTime } from "./local-time.tsx";
import { modalityText, moneyText } from "./request-labels.ts";

// DEV-001 pass 6: one listed attorney's public offers and next opening.
export type AttorneyCardDetails = {
  readonly nextWindowStart: string | null;
  readonly offers: readonly {
    readonly modality: string;
    readonly durationMinutes: number;
    readonly listedPriceMinor: number;
    readonly currency: string;
  }[];
};

// The most length chips a card shows (the design's three columns).
const MAX_LENGTH_CHIPS = 3;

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
  // The selection page for each request path the attorney offers now.
  readonly talkNowHref: string | null;
  readonly scheduleHref: string | null;
  // DEV-001 pass 5: the photo route's address of the attorney's published
  // profile photo, when there is one.
  readonly photoUrl?: string | null;
  // DEV-001 pass 6: the page's card facts for this attorney, when read.
  readonly details?: AttorneyCardDetails | null;
  // DEV-001 hosted E2E r116 O-d: the legal issue the list is filtered to;
  // the card names it when the attorney practises it (else their first).
  readonly filteredArea?: string | null;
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

function CameraIcon() {
  return (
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
      <rect x="3" y="6" width="13" height="12" rx="2.5" />
      <path d="m16 10 5-3v10l-5-3" />
    </svg>
  );
}

function PhoneIcon() {
  return (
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
      <path d="M5.6 3.5h2.9l1.6 4.1-2.1 1.3a11.2 11.2 0 0 0 7.1 7.1l1.3-2.1 4.1 1.6v2.9a2 2 0 0 1-2.2 2A16.6 16.6 0 0 1 3.6 5.7a2 2 0 0 1 2-2.2z" />
    </svg>
  );
}

// The offered types in the database's own order, each once.
export function offeredModalities(
  details: AttorneyCardDetails | null,
): readonly string[] {
  return [...new Set((details?.offers ?? []).map((offer) => offer.modality))];
}

// The length chips: each offer in the database's order (type, then length),
// labelled with its length, and with its type when the attorney offers more
// than one; at most three.
export function lengthChips(details: AttorneyCardDetails | null): readonly {
  readonly key: string;
  readonly label: string;
  readonly price: string;
}[] {
  const offers = details?.offers ?? [];
  const several = offeredModalities(details).length > 1;
  return offers.slice(0, MAX_LENGTH_CHIPS).map((offer) => ({
    key: `${offer.modality}|${offer.durationMinutes}`,
    label: several
      ? `${offer.durationMinutes} min · ${modalityText(offer.modality)}`
      : `${offer.durationMinutes} min`,
    price: moneyText(offer.listedPriceMinor, offer.currency),
  }));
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
  talkNowHref,
  scheduleHref,
  photoUrl = null,
  details = null,
  filteredArea = null,
}: AttorneyCardProps) {
  const area = cardAreaOf(entry.practiceAreas, filteredArea);
  const chips = lengthChips(details);
  const next = details?.nextWindowStart ?? null;
  return (
    <article
      className="rz acard"
      data-rz="directory.card"
      aria-label={entry.displayName}
    >
      <AppLink
        className="portrait rz-portrait"
        href={profileHref}
        tabIndex={-1}
      >
        <AttorneyPortrait name={entry.displayName} photoUrl={photoUrl} />
        {entry.availableNow ? (
          <span className="status now">
            <span className="dot" />
            {AVAILABLE_NOW}
          </span>
        ) : entry.scheduledAvailability ? (
          next === null ? (
            <span className="status">
              <CalendarIcon />
              {SCHEDULED_AVAILABILITY}
            </span>
          ) : (
            <span className="status">
              <CalendarIcon />
              Next opening
              <span className="t">
                <LocalTime at={next} style="day-time" />
              </span>
            </span>
          )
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
            {NO_AVAILABILITY_SHOWN}
          </span>
        )}
      </AppLink>
      <div className="bd">
        <h3 className="name">
          <AppLink href={profileHref}>{entry.displayName}</AppLink>
        </h3>
        {area === null ? null : <p className="area">{area}</p>}
        {entry.headline === null ? null : (
          <p className="spec" title={entry.headline}>
            {entry.headline}
          </p>
        )}
        <div className="info">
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
              <path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" />
              <circle cx="12" cy="9.5" r="2.5" />
            </svg>
            <span>Listed in {jurisdictionName}</span>
          </span>
          {offeredModalities(details).map((modality) => (
            <span className="i" key={modality}>
              {/audio|phone/.test(modality) ? <PhoneIcon /> : <CameraIcon />}
              <span>{modalityText(modality)}</span>
            </span>
          ))}
        </div>
        {chips.length === 0 ? null : (
          <ul
            className="dur rz-dur"
            aria-label="Offered lengths and listed prices"
          >
            {chips.map((chip) => (
              <li className="dopt rz-dopt" key={chip.key}>
                <span className="tx">
                  <span className="dl">{chip.label}</span>
                  <span className="dv">{chip.price}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="acts">
          {talkNowHref === null ? null : (
            <AppLink className="btn btn-ink" href={talkNowHref}>
              <span className="dot l-bg3ddc84" />
              Talk now
            </AppLink>
          )}
          {scheduleHref === null ? null : (
            <AppLink
              className={talkNowHref === null ? "btn btn-ink" : "btn btn-line"}
              href={scheduleHref}
            >
              <CalendarIcon />
              Schedule
            </AppLink>
          )}
          <AppLink className="btn btn-line" href={profileHref}>
            View profile
          </AppLink>
        </div>
      </div>
    </article>
  );
}
