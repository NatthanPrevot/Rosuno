// The public attorney profile of the owner's UI/UX design (DEV-001 release
// 4, pass 15c; Profile.dc.html, Profile_tpl: the profile on the left and the
// booking panel on the right), shared by the public profile page and the
// attorney's own profile editor, whose full-profile preview is this same
// component (the owner's directive: "The attorney profile editor must use
// the actual public attorney card and profile components as its live
// preview").
//
// Presentation only, from the caller's values, each the public reads' own
// answer (the public profile, its offers and open windows, the published
// reviews and the published photo) or, in the editor, the values being
// typed: the portrait; the availability pill (Available now, or the next
// opening); the name the caller draws (the page's own title element); the
// practice area and headline; the published reviews' count and average with
// stars (computed by the database from real ratings; never on cards); the
// facts (experience, where licensed, consultation types); About with Read
// more; the practice areas and their specializations; Licensing with the
// design's statement and its pending-policy placeholder; the reviews; and
// the booking panel: "Nothing is booked until <name> accepts", the Talk now
// and Schedule tabs for the paths the attorney offers now, the choice of how
// to talk (with the next opening on Schedule), the lengths and fees in two
// columns and the consultation types. On a phone the panels stack (the
// design's own mobile layout) and a sticky bar keeps "Request a
// consultation" in reach until the panel itself is reached.
//
// The booking panel's links are the caller's fixed first-party addresses
// (this profile's own tabs, the directory); its form is the caller's
// (ProfileBookingForm, a plain GET of the selection page). In the editor's
// preview (no booking given) nothing is a link or a control. No language,
// save or rating on a card is drawn (there is no data or feature behind
// them), and nothing writes an inline style.

import type { ReactNode } from "react";

import { AppLink } from "./app-link.tsx";
import { AttorneyPortrait } from "./attorney-portrait.tsx";
import { PUBLIC_REVIEWS_NOTE, RATING_LABELS } from "./completion-labels.ts";
import {
  AVAILABLE_NOW,
  NO_OFFERS,
  OFFERS_JURISDICTION_NOTE,
  OFFERS_NOTE,
  PROFILE_JURISDICTION_NOTE,
} from "./discovery-labels.ts";
import { LocalTime } from "./local-time.tsx";
import { PUBLIC_AREAS_NOTE } from "./practice-area-labels.ts";
import { ProfileBio } from "./profile-bio.tsx";
import { modalityText, moneyText } from "./request-labels.ts";

export type ProfileOffer = {
  readonly modality: string;
  readonly durationMinutes: number;
  readonly listedPriceMinor: number;
  readonly currency: string;
};

export type ProfileReviews = {
  readonly count: number;
  // The database's own average of the published ratings, or null.
  readonly average: number | null;
  readonly reviews: readonly {
    readonly rating: number;
    readonly text: string | null;
    readonly publishedAt: string;
  }[];
};

export type AttorneyProfileContent = {
  readonly name: string;
  readonly headline: string | null;
  readonly bio: string | null;
  readonly yearsExperience: number | null;
  readonly practiceAreas: readonly string[];
  // Each practice area with its specializations, when read (else the plain
  // area names are shown).
  readonly areaDetails: readonly {
    readonly name: string;
    readonly subcategories: readonly string[];
  }[];
  // The jurisdictions the profile is listed in (each requires a licence
  // there), by name.
  readonly licensedIn: readonly string[];
  readonly availableNow: boolean;
  // The start of the first open window, or null.
  readonly nextOpening: string | null;
  readonly offers: readonly ProfileOffer[];
  readonly photoUrl: string | null;
  readonly reviews: ProfileReviews | null;
};

// The public page's booking panel: the tabs and choices as this profile's
// own addresses, the open tab's form, and the directory.
export type ProfileBooking = {
  // Whether the profile was opened for one jurisdiction (prices and open
  // times are per jurisdiction).
  readonly jurisdictionKnown: boolean;
  readonly talkNowHref: string | null;
  readonly scheduleHref: string | null;
  readonly current: "instant" | "scheduled" | null;
  readonly form: ReactNode | null;
  readonly directoryHref: string;
};

// The consultation types in words ("Video or audio").
export function consultationTypesText(
  offers: readonly ProfileOffer[],
): string | null {
  const types = [...new Set(offers.map((offer) => offer.modality))].map(
    (modality, index) =>
      index === 0
        ? modalityText(modality)
        : modalityText(modality).toLowerCase(),
  );
  if (types.length === 0) {
    return null;
  }
  return types.length === 1
    ? types[0]
    : `${types.slice(0, -1).join(", ")} or ${types[types.length - 1]}`;
}

// The fee rows: each offered length (with its type when the attorney offers
// more than one) and its listed price.
export function feeRowsOf(offers: readonly ProfileOffer[]): readonly {
  readonly key: string;
  readonly label: string;
  readonly price: string;
}[] {
  const several = new Set(offers.map((offer) => offer.modality)).size > 1;
  return offers.map((offer) => ({
    key: `${offer.modality}|${offer.durationMinutes}|${offer.currency}`,
    label: several
      ? `${offer.durationMinutes} min · ${modalityText(offer.modality)}`
      : `${offer.durationMinutes} min`,
    price: moneyText(offer.listedPriceMinor, offer.currency),
  }));
}

function experienceText(years: number): string {
  return years === 1 ? "1 year in practice" : `${years} years in practice`;
}

function StarIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M12 3.2l2.6 5.6 6.1.7-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6-4.5-4.2 6.1-.7z" />
    </svg>
  );
}

// Five stars, the first `filled` drawn full (a published rating, 1 to 5).
function Stars({
  filled,
  label,
}: {
  readonly filled: number;
  readonly label: string;
}) {
  return (
    <span className="row rz-pf-stars" role="img" aria-label={label}>
      {[1, 2, 3, 4, 5].map((n) => (
        <span className={n <= filled ? "rz-pf-star on" : "rz-pf-star"} key={n}>
          <StarIcon />
        </span>
      ))}
    </span>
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

// A link in the public page, or the same element inert in the preview.
function Choice({
  href,
  children,
}: {
  readonly href: string | null;
  readonly children: ReactNode;
}) {
  return href === null ? (
    <span className="choice rz-pf-inert" aria-disabled="true">
      {children}
    </span>
  ) : (
    <AppLink className="choice" href={href}>
      {children}
    </AppLink>
  );
}

export function AttorneyProfile({
  content,
  title,
  titleId,
  booking,
}: {
  readonly content: AttorneyProfileContent;
  // The caller's own title element (the page's h1, or the preview's).
  readonly title: ReactNode;
  readonly titleId: string;
  // The public page's booking panel, or null for the editor's preview.
  readonly booking: ProfileBooking | null;
}) {
  const preview = booking === null;
  const name = content.name;
  const area = content.practiceAreas[0] ?? null;
  const types = consultationTypesText(content.offers);
  const fees = feeRowsOf(content.offers);
  const reviews =
    content.reviews !== null && content.reviews.count > 0
      ? content.reviews
      : null;
  const talkNow = preview ? content.availableNow : booking.talkNowHref !== null;
  const schedule = preview
    ? content.nextOpening !== null
    : booking.scheduleHref !== null;
  const nextOpening =
    content.nextOpening === null ? null : (
      <LocalTime at={content.nextOpening} style="day-time" />
    );
  const availability = content.availableNow ? (
    AVAILABLE_NOW
  ) : nextOpening !== null ? (
    <>Next opening · {nextOpening}</>
  ) : (
    "Not taking requests right now"
  );
  return (
    <div
      className={preview ? "pm2 rz-pfv rz-pfv-preview" : "pm2 l-mt14 rz-pfv"}
      aria-labelledby={titleId}
    >
      <div className="pm2-l">
        <div className="pm2-head">
          <div className="pm-portrait rz-portrait">
            <AttorneyPortrait name={name} photoUrl={content.photoUrl} />
          </div>
          <div className="stack l-g0-minw0">
            <div className="row l-g8-fwrwrap rz-pf-pills">
              {content.availableNow ? (
                <span className="pill ok">
                  <i />
                  {AVAILABLE_NOW}
                </span>
              ) : nextOpening !== null ? (
                <span className="pill muted">
                  <span>Next opening · {nextOpening}</span>
                </span>
              ) : preview ? null : (
                <span className="pill muted">
                  Not taking requests right now
                </span>
              )}
            </div>
            {title}
            {area === null ? null : (
              <p className="sm l-mt4-fs15-fw500-cink-2">{area}</p>
            )}
            {content.headline === null ? null : (
              <p className="body l-mt8-fs15_5 rz-pf-headline">
                {content.headline}
              </p>
            )}
            {reviews === null ? null : (
              <div className="row l-g14-mt12-fwrwrap">
                <a
                  className="rev link"
                  href="#pm-reviews"
                  aria-label={
                    reviews.average === null
                      ? `${reviews.count} published ${reviews.count === 1 ? "review" : "reviews"}`
                      : `Average rating ${reviews.average.toFixed(1)} of 5 from ${reviews.count} published ${reviews.count === 1 ? "review" : "reviews"}`
                  }
                >
                  {reviews.average === null ? null : (
                    <>
                      <StarIcon />
                      {reviews.average.toFixed(1)}
                    </>
                  )}
                  <span>
                    {`${reviews.average === null ? "" : "· "}${reviews.count} ${reviews.count === 1 ? "review" : "reviews"}`}
                  </span>
                </a>
              </div>
            )}
          </div>
        </div>
        <dl className="pm2-facts">
          {content.yearsExperience === null ? null : (
            <div>
              <dt>Experience</dt>
              <dd>{experienceText(content.yearsExperience)}</dd>
            </div>
          )}
          <div>
            <dt>Licensed in</dt>
            <dd>
              {content.licensedIn.length === 0
                ? "Not shown yet"
                : content.licensedIn.join(", ")}
            </dd>
          </div>
          {types === null ? null : (
            <div>
              <dt>Consultation types</dt>
              <dd>{types}</dd>
            </div>
          )}
        </dl>
        {content.bio === null && !preview ? null : (
          <section className="pm2-sec" aria-labelledby={`${titleId}-about`}>
            <h2 className="lbl-sm" id={`${titleId}-about`}>
              About
            </h2>
            {content.bio === null ? (
              <p className="body subtle">
                Your biography appears here once you add it.
              </p>
            ) : (
              <ProfileBio text={content.bio} />
            )}
          </section>
        )}
        {content.practiceAreas.length === 0 ? null : (
          <section className="pm2-sec" aria-labelledby={`${titleId}-areas`}>
            <h2 className="lbl-sm" id={`${titleId}-areas`}>
              Practice areas and focus
            </h2>
            {content.areaDetails.length === 0 ? (
              <div className="row l-g6-mt10-fwrwrap">
                {content.practiceAreas.map((name, index) => (
                  <span
                    className={index === 0 ? "tag rz-pf-area" : "tag"}
                    key={name}
                  >
                    {name}
                  </span>
                ))}
              </div>
            ) : (
              content.areaDetails.map((detail, index) => (
                <div className="row l-g6-mt10-fwrwrap" key={detail.name}>
                  <span className={index === 0 ? "tag rz-pf-area" : "tag"}>
                    {detail.name}
                  </span>
                  {detail.subcategories.map((sub) => (
                    <span className="tag" key={sub}>
                      {sub}
                    </span>
                  ))}
                </div>
              ))
            )}
            <p className="xs subtle l-mt8">{PUBLIC_AREAS_NOTE}</p>
          </section>
        )}
        <section className="pm2-sec" aria-labelledby={`${titleId}-licensing`}>
          <h2 className="lbl-sm" id={`${titleId}-licensing`}>
            Licensing
          </h2>
          <p className="sm l-mt8">
            {content.licensedIn.length === 0
              ? "Where this attorney is licensed is shown once the profile is listed."
              : `Licensed in ${content.licensedIn.join(", ")}`}
          </p>
          <p className="xs subtle l-mt4">
            An attorney can only advise on matters where they’re licensed to
            practice.{" "}
            <span className="ph">
              [Verification status — per verification policy]
            </span>
          </p>
        </section>
        {reviews === null ? null : (
          <section
            className="pm2-sec"
            id="pm-reviews"
            aria-labelledby={`${titleId}-reviews`}
          >
            <h2 className="lbl-sm" id={`${titleId}-reviews`}>
              Reviews
            </h2>
            <p className="xs subtle l-mt8">{PUBLIC_REVIEWS_NOTE}</p>
            {reviews.average === null ? null : (
              <div className="row rz-pf-score">
                <span className="num rz-pf-avg">
                  {reviews.average.toFixed(1)}
                </span>
                <span className="stack l-g1">
                  <Stars
                    filled={Math.round(reviews.average)}
                    label={`Average rating ${reviews.average.toFixed(1)} of 5`}
                  />
                  <span className="xs subtle">
                    {`${reviews.count} ${reviews.count === 1 ? "review" : "reviews"}`}
                  </span>
                </span>
              </div>
            )}
            <div className="stack l-g0-mt8">
              {reviews.reviews.map((review, index) => (
                <div className="pm-rev" key={`${review.publishedAt}-${index}`}>
                  <div className="row between">
                    <Stars
                      filled={review.rating}
                      label={`Rating: ${RATING_LABELS[review.rating] ?? `${review.rating} of 5`}`}
                    />
                    <span className="xs subtle">
                      Published{" "}
                      <LocalTime at={review.publishedAt} style="date" />
                    </span>
                  </div>
                  {review.text === null ? null : (
                    <p className="sm l-mt6-cink-2">{`“${review.text}”`}</p>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
      {preview || booking.current !== null ? null : (
        // On a phone the panel comes after the profile: this bar keeps the
        // request in reach until the panel itself is reached.
        <div className="rz-pf-bar">
          <span className="stack l-g1 rz-pf-bar__t">
            <span className="sm l-fw600">Request a consultation</span>
            <span className="xs subtle">{availability}</span>
          </span>
          {booking.talkNowHref !== null ? (
            <AppLink className="btn btn-ink" href={booking.talkNowHref}>
              <span className="dot l-bg3ddc84" />
              Talk now
            </AppLink>
          ) : booking.scheduleHref !== null ? (
            <AppLink className="btn btn-ink" href={booking.scheduleHref}>
              <CalendarIcon />
              Schedule
            </AppLink>
          ) : (
            <AppLink className="btn btn-line" href={booking.directoryHref}>
              Browse attorneys
            </AppLink>
          )}
        </div>
      )}
      <aside
        className="pm2-r"
        aria-label="Request a consultation"
        id={preview ? undefined : "booking"}
      >
        <div className="pm2-rh">
          <div className="stack l-g2-pr48">
            <p className="h4 l-fs17">Request a consultation</p>
            <p className="xs subtle">{`Nothing is booked until ${name} accepts.`}</p>
          </div>
          {preview || booking.current === null ? null : (
            <nav
              className="tabs l-mt12 rz-book-tabs"
              aria-label={`How to talk with ${name}`}
            >
              {/* DEV-001 release 6 (pass 17a): the tabs switch the booking
                  panel in place (the App Router, the scroll position kept,
                  the history entry replaced); the page reads them as
                  before. */}
              {booking.talkNowHref === null ? null : (
                <AppLink
                  className={booking.current === "instant" ? "on" : undefined}
                  href={booking.talkNowHref}
                  scroll={false}
                  replace
                  aria-current={
                    booking.current === "instant" ? "page" : undefined
                  }
                >
                  Talk now
                </AppLink>
              )}
              {booking.scheduleHref === null ? null : (
                <AppLink
                  className={booking.current === "scheduled" ? "on" : undefined}
                  href={booking.scheduleHref}
                  scroll={false}
                  replace
                  aria-current={
                    booking.current === "scheduled" ? "page" : undefined
                  }
                >
                  Schedule
                </AppLink>
              )}
            </nav>
          )}
        </div>
        {!preview && booking.current !== null && booking.form !== null ? (
          booking.form
        ) : (
          <div className="pm2-rb">
            {!preview && !booking.jurisdictionKnown ? (
              <div className="well l-p16-18-r12">
                <p className="sm">{PROFILE_JURISDICTION_NOTE}</p>
                <AppLink
                  className="btn btn-line btn-sm l-mt10"
                  href={booking.directoryHref}
                >
                  Choose a state in the directory
                </AppLink>
              </div>
            ) : !talkNow && !schedule ? (
              <div className="well l-p16-18-r12">
                <p className="sm l-fw600">Not taking requests right now</p>
                <p className="xs subtle l-mt4">
                  {`${name} has no open times and isn’t available to talk now. You can browse other attorneys.`}
                </p>
              </div>
            ) : (
              <>
                <p className="sm l-fw600">How would you like to talk?</p>
                <div className="stack l-g8-mt10">
                  {talkNow ? (
                    <Choice href={preview ? null : booking.talkNowHref}>
                      <span className="ci l-bge9f6ee">
                        <span className="dot" />
                      </span>
                      <span className="stack l-g2-f1">
                        <span className="sm l-fw600">Talk now</span>
                        <span className="xs subtle">
                          {`${name} is available now. You’ll meet once they accept.`}
                        </span>
                        {/* DEV-001 pass 3 (N-P3, N-C2): the window runs
                            from the payment check; no fixed time here. */}
                        <span className="xs subtle">
                          {`Once your payment is checked, ${name} has a few minutes to respond.`}
                        </span>
                      </span>
                    </Choice>
                  ) : null}
                  {schedule ? (
                    <Choice href={preview ? null : booking.scheduleHref}>
                      <span className="ci" aria-hidden="true">
                        <CalendarIcon />
                      </span>
                      <span className="stack l-g2-f1">
                        <span className="sm l-fw600">Schedule a time</span>
                        <span className="xs subtle">
                          {nextOpening === null ? (
                            "Choose one of the open times"
                          ) : (
                            <>Next opening · {nextOpening}</>
                          )}
                        </span>
                      </span>
                    </Choice>
                  ) : null}
                </div>
              </>
            )}
            <p className="lbl-sm l-mt22">{`Lengths and fees · set by ${name}`}</p>
            {fees.length === 0 ? (
              <p className="sm muted l-mt6">
                {preview
                  ? "Consultation options appear here once you set them."
                  : NO_OFFERS}
              </p>
            ) : (
              <>
                <div className="stack divide l-mt6">
                  {fees.map((fee) => (
                    <div className="row between l-p9-0" key={fee.key}>
                      <span className="sm">{fee.label}</span>
                      <span className="sm num l-fw600">{fee.price}</span>
                    </div>
                  ))}
                </div>
                {types === null ? null : (
                  <p className="xs subtle l-mt8">{types}</p>
                )}
                <p className="xs subtle l-mt8">
                  {preview || booking.jurisdictionKnown
                    ? OFFERS_NOTE
                    : OFFERS_JURISDICTION_NOTE}
                </p>
              </>
            )}
            {preview ? (
              <p className="xs subtle l-mt14 rz-pf-only">
                Preview only — not clickable
              </p>
            ) : (
              <AppLink className="link sm l-mt22" href={booking.directoryHref}>
                Back to the directory
              </AppLink>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
