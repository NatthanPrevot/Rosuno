// The public attorney profile (MVP-001 S5 and S6 PS-A3; MBS section 10), in
// the owner's UI/UX design (the profile and its booking panel side by side).
//
// Rendered on the server for every request. The profile, the public offers
// and the open times are the database's own allowlisted answer, shown in its
// own order; the published reviews come through the public review sources
// only. The booking panel links to the selection page for each request path
// the attorney offers; nothing is requested, held or stored here. DEV-001
// pass 6: a profile opened from a result carries that result's directory
// context (practice area, availability filter, page), which the selection
// records as the filters the client saw; the request path travels
// separately. Without a context (a direct link) the path is the filter, on
// the first page (owner decision D1 interim). DEV-001
// pass 5 (Feature 4): the attorney's published profile photo, from the one
// public photo read, in the portrait (initials without one).
//
// DEV-001 pass 10 (PASS3 C-PROF-1, C-PROF-2; Profile.dc.html 77-198): the
// booking panel's Talk now and Schedule tabs (the profile's own "book"
// value, for a path the attorney offers now). Each tab is a plain GET form
// of the selection page with the selection's own fields, a length and type
// from the attorney's public offers and, for Schedule, an optional date from
// the open windows (the month calendar, in the viewer's zone); the Review
// page offers the exact start times. No start time is read here, and the
// selection records only its own fields: the panel's choice only travels.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { resolvePublicPhotoPaths } from "../../../src/application/attorney-photo.ts";
import { optionValueOf } from "../../../src/application/consultation-request.ts";
import {
  directoryPathOf,
  profileContextOf,
  profilePathFor,
  profileSelectionOf,
  resolveAttorneyProfile,
  selectionFields,
} from "../../../src/application/discovery.ts";
import { SELECTION_PATH } from "../../../src/application/sign-in-continuation.ts";
import { resolvePublicReviews } from "../../../src/application/reviews.ts";
import { getShellView } from "../../../src/application/shell.ts";
import { PUBLIC_REVIEW_SOURCES } from "../../../src/infrastructure/consultations/completion-adapter.ts";
import { DISCOVERY_SOURCES } from "../../../src/infrastructure/discovery/discovery-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../src/infrastructure/identity/server-session-source.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import {
  PUBLIC_REVIEWS_NOTE,
  RATING_LABELS,
} from "../../../src/presentation/completion-labels.ts";
import { AttorneyPortrait } from "../../../src/presentation/attorney-portrait.tsx";
import { Alert } from "../../../src/presentation/design-system.tsx";
import {
  AVAILABLE_NOW,
  NO_OFFERS,
  NO_WINDOWS,
  offerText,
  OFFERS_JURISDICTION_NOTE,
  OFFERS_NOTE,
  PROFILE_JURISDICTION_NOTE,
  utcText,
  WINDOWS_NOTE,
  yearsText,
} from "../../../src/presentation/discovery-labels.ts";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import { PUBLIC_AREAS_NOTE } from "../../../src/presentation/practice-area-labels.ts";
import { ProfileBookingForm } from "../../../src/presentation/profile-booking.tsx";
import {
  modalityText,
  moneyText,
} from "../../../src/presentation/request-labels.ts";
import { SitePage } from "../../../src/presentation/site-chrome.tsx";
import { signOut } from "../../sign-in/actions.ts";
import { siteSessionFor } from "../../site-session.ts";

export const metadata: Metadata = {
  title: "Attorney profile",
};

function firstNameOf(name: string): string {
  return name.split(/\s+/)[0] ?? name;
}

// DEV-001 pass 10 (PASS3 C-PROF-1): the booking panel's tab, the profile's
// own "book" query value: exactly "instant" or "scheduled", else none (the
// panel then asks how to talk, as before).
function bookOf(value: string | string[] | undefined) {
  return value === "instant" || value === "scheduled" ? value : null;
}

export default async function AttorneyProfilePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly attorney: string }>;
  readonly searchParams: Promise<{
    readonly jurisdiction?: string | string[];
    readonly practice_area?: string | string[];
    readonly availability?: string | string[];
    readonly page?: string | string[];
    readonly modality?: string | string[];
    readonly duration?: string | string[];
    readonly max_price?: string | string[];
    // DEV-001 pass 10: the booking panel's tab.
    readonly book?: string | string[];
  }>;
}) {
  await connection();
  const { attorney } = await params;
  const { jurisdiction, book: bookValue, ...seen } = await searchParams;
  const view = await resolveAttorneyProfile(
    DISCOVERY_SOURCES,
    attorney,
    jurisdiction,
  );
  if (view.status === "not-found") {
    notFound();
  }
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  // DEV-001 pass 15c: a staff member's header offers the staff workspace.
  const session = await siteSessionFor(shell);
  if (view.status !== "ready") {
    await logRequestEvent("warn", "discovery.view_unavailable", {
      route: "/attorneys/[attorney]",
      outcome: view.status,
    });
    return (
      <SitePage session={session} signOut={signOut}>
        <section className="wrap pg l-pt28 rz-section-end">
          <h1 className="h2 l-fs40" data-rz="profile.title" id="profile-title">
            Attorney profile
          </h1>
          <div className="l-mt24">
            <Alert tone="error" title="Something went wrong" role="alert">
              This profile could not be shown right now. Please try again later.
            </Alert>
          </div>
        </section>
      </SitePage>
    );
  }
  const { profile, jurisdictionId, offers } = view;
  const years = yearsText(profile.yearsExperience);
  const [reviews, photos] = await Promise.all([
    resolvePublicReviews(PUBLIC_REVIEW_SOURCES, attorney),
    resolvePublicPhotoPaths(ATTORNEY_PHOTO_SOURCES, [attorney]),
  ]);
  const first = firstNameOf(profile.displayName);
  const context = profileContextOf(seen, jurisdictionId);
  const directory =
    context !== null
      ? directoryPathOf(context)
      : jurisdictionId === null
        ? "/find-an-attorney"
        : `/find-an-attorney?jurisdiction=${jurisdictionId}`;
  const talkNow =
    jurisdictionId !== null && profile.availableNow
      ? profileSelectionOf(attorney, jurisdictionId, context, "instant")
      : null;
  const schedule =
    jurisdictionId !== null && profile.windows.length > 0
      ? profileSelectionOf(attorney, jurisdictionId, context, "scheduled")
      : null;
  // DEV-001 pass 10 (PASS3 C-PROF-1): the booking panel's tab, only for a
  // path the attorney offers now, and each tab's address (this profile, its
  // context and the tab).
  const asked = bookOf(bookValue);
  const book =
    (asked === "instant" && talkNow !== null) ||
    (asked === "scheduled" && schedule !== null)
      ? asked
      : null;
  const tabHref = (path: "instant" | "scheduled") =>
    `${
      context !== null
        ? profilePathFor(attorney, context)
        : `/attorneys/${attorney}?jurisdiction=${jurisdictionId}`
    }&book=${path}#booking`;
  const booking =
    book === "instant" ? talkNow : book === null ? null : schedule;
  // The attorney's public offers as the panel's lengths: the Review page's
  // own option value, the length, the type and the listed price.
  const bookingOptions = offers.map((offer) =>
    Object.freeze({
      value: optionValueOf(offer),
      length: `${offer.durationMinutes} min`,
      type: modalityText(offer.modality),
      price: moneyText(offer.listedPriceMinor, offer.currency),
    }),
  );
  return (
    <SitePage session={session} signOut={signOut}>
      <section className="wrap pg l-pt28 rz-section-end rz-profile">
        <nav className="crumbs" aria-label="Breadcrumb">
          <a href="/">Home</a>
          <span aria-hidden="true">/</span>
          <a href={directory}>Find an attorney</a>
          <span aria-hidden="true">/</span>
          <span className="l-cink" aria-current="page">
            {profile.displayName}
          </span>
        </nav>
        <div className="pm2 l-mt14" aria-labelledby="profile-title">
          <div className="pm2-l">
            <div className="pm2-head">
              <div className="pm-portrait rz-portrait">
                <AttorneyPortrait
                  name={profile.displayName}
                  photoUrl={photos.get(attorney) ?? null}
                />
              </div>
              <div className="stack l-g0-minw0">
                <div className="row l-g8-fwrwrap">
                  {profile.availableNow ? (
                    <span className="pill ok">
                      <i />
                      {AVAILABLE_NOW}
                    </span>
                  ) : null}
                </div>
                <h1
                  className="h2 l-fs32-mt12"
                  data-rz="profile.title"
                  id="profile-title"
                >
                  {profile.displayName}
                </h1>
                {profile.practiceAreas.length === 0 ? null : (
                  <p className="sm l-mt4-fs15-fw500-cink-2">
                    {profile.practiceAreas[0]}
                  </p>
                )}
                {profile.headline === null ? null : (
                  <p className="body l-mt8-fs15_5">{profile.headline}</p>
                )}
                {reviews === null || reviews.count === 0 ? null : (
                  <div className="row l-g14-mt12-fwrwrap">
                    <a className="rev link l-fw600" href="#pm-reviews">
                      {`${reviews.count} published ${reviews.count === 1 ? "review" : "reviews"}${
                        reviews.average === null
                          ? ""
                          : `, average rating ${reviews.average.toFixed(1)} of 5`
                      }`}
                    </a>
                  </div>
                )}
              </div>
            </div>
            <dl className="pm2-facts">
              {years === null ? null : (
                <div>
                  <dt>Experience</dt>
                  <dd>{years}</dd>
                </div>
              )}
              <div>
                <dt>Listed in</dt>
                <dd>{profile.jurisdictions.map((j) => j.name).join(", ")}</dd>
              </div>
            </dl>
            {profile.bio === null ? null : (
              <section className="pm2-sec" aria-labelledby="pm-about">
                <h2 className="lbl-sm" id="pm-about">
                  About
                </h2>
                <p className="body prose-pl l-mt8-cink-2-fs15">{profile.bio}</p>
              </section>
            )}
            {/* DEV-001 pass 5: the practice areas offered on Rosuno in the
                chosen jurisdiction, each with its specializations, and the
                note that Rosuno approval is not a licence or certification. */}
            {profile.practiceAreas.length === 0 ? null : (
              <section className="pm2-sec" aria-labelledby="pm-areas">
                <h2 className="lbl-sm" id="pm-areas">
                  Practice areas offered on Rosuno
                </h2>
                {view.areaDetails.length === 0 ? (
                  <div className="row l-g6-mt10-fwrwrap">
                    {profile.practiceAreas.map((area) => (
                      <span className="tag l-h26" key={area}>
                        {area}
                      </span>
                    ))}
                  </div>
                ) : (
                  view.areaDetails.map((area) => (
                    <div className="row l-g6-mt10-fwrwrap" key={area.name}>
                      <span className="tag l-h26">{area.name}</span>
                      {area.subcategories.map((sub) => (
                        <span className="xs subtle" key={sub}>
                          {sub}
                        </span>
                      ))}
                    </div>
                  ))
                )}
                <p className="xs subtle l-mt8">{PUBLIC_AREAS_NOTE}</p>
              </section>
            )}
            {reviews === null || reviews.count === 0 ? null : (
              <section
                className="pm2-sec"
                id="pm-reviews"
                aria-labelledby="pm-rev-h"
              >
                <h2 className="lbl-sm" id="pm-rev-h">
                  Client reviews
                </h2>
                <p className="xs subtle l-mt8">{PUBLIC_REVIEWS_NOTE}</p>
                <div className="stack l-g0-mt8">
                  {reviews.reviews.map((review, index) => (
                    <div
                      className="pm-rev"
                      key={`${review.publishedAt}-${index}`}
                    >
                      <div className="row between">
                        <span className="sm l-fw600">
                          {`Rating: ${RATING_LABELS[review.rating]}`}
                        </span>
                        <span className="xs subtle">
                          {`Published ${utcText(review.publishedAt)}`}
                        </span>
                      </div>
                      {review.text === null ? null : (
                        <p className="sm l-mt6-cink-2">{review.text}</p>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
          <aside
            className="pm2-r"
            aria-label="Request a consultation"
            id="booking"
          >
            <div className="pm2-rh">
              <div className="stack l-g2-pr48">
                <p className="h4 l-fs17">Request a consultation</p>
                <p className="xs subtle">
                  Nothing is booked until {first} accepts.
                </p>
              </div>
              {/* DEV-001 pass 10 (PASS3 C-PROF-1): the design's tabs, one
                  for each path the attorney offers now, as this profile's
                  own addresses. */}
              {booking === null ? null : (
                <nav
                  className="tabs l-mt12 rz-book-tabs"
                  aria-label={`How to talk with ${first}`}
                >
                  {talkNow === null ? null : (
                    <a
                      className={book === "instant" ? "on" : undefined}
                      href={tabHref("instant")}
                      aria-current={book === "instant" ? "page" : undefined}
                    >
                      Talk now
                    </a>
                  )}
                  {schedule === null ? null : (
                    <a
                      className={book === "scheduled" ? "on" : undefined}
                      href={tabHref("scheduled")}
                      aria-current={book === "scheduled" ? "page" : undefined}
                    >
                      Schedule
                    </a>
                  )}
                </nav>
              )}
            </div>
            {booking !== null && book !== null ? (
              <ProfileBookingForm
                action={SELECTION_PATH}
                fields={selectionFields(booking)}
                path={book}
                first={first}
                options={bookingOptions}
                windows={
                  book === "scheduled"
                    ? profile.windows.map((window) => ({
                        start: window.startsAt,
                        end: window.endsAt,
                      }))
                    : []
                }
              />
            ) : (
              <div className="pm2-rb">
                {jurisdictionId === null ? (
                  <div className="well l-p16-18-r12">
                    <p className="sm">{PROFILE_JURISDICTION_NOTE}</p>
                    <a className="btn btn-line btn-sm l-mt10" href={directory}>
                      Choose a state in the directory
                    </a>
                  </div>
                ) : talkNow === null && schedule === null ? (
                  <div className="well l-p16-18-r12">
                    <p className="sm l-fw600">Not taking requests right now</p>
                  </div>
                ) : (
                  <>
                    <p className="sm l-fw600">How would you like to talk?</p>
                    <div className="stack l-g8-mt10">
                      {talkNow === null ? null : (
                        <a className="choice" href={tabHref("instant")}>
                          <span className="ci l-bge9f6ee">
                            <span className="dot" />
                          </span>
                          <span className="stack l-g2-f1">
                            <span className="sm l-fw600">Talk now</span>
                            <span className="xs subtle">{AVAILABLE_NOW}</span>
                            {/* DEV-001 pass 3 (N-P3, N-C2): the window runs
                                from the payment check; no fixed time here. */}
                            <span className="xs subtle">
                              {`Once your payment is checked, ${first} has a few minutes to respond.`}
                            </span>
                          </span>
                        </a>
                      )}
                      {schedule === null ? null : (
                        <a className="choice" href={tabHref("scheduled")}>
                          <span className="ci" aria-hidden="true" />
                          <span className="stack l-g2-f1">
                            <span className="sm l-fw600">Schedule a time</span>
                            <span className="xs subtle">
                              Choose one of the open times
                            </span>
                          </span>
                        </a>
                      )}
                    </div>
                  </>
                )}
                <p className="lbl-sm l-mt22">
                  Lengths and fees · set by {first}
                </p>
                {offers.length === 0 ? (
                  <p className="sm muted l-mt6">{NO_OFFERS}</p>
                ) : (
                  <>
                    <div className="stack divide l-mt6">
                      {offers.map((offer) => (
                        <div
                          className="row between l-p9-0"
                          key={`${offer.modality}-${offer.durationMinutes}-${offer.currency}`}
                        >
                          <span className="sm">{offerText(offer)}</span>
                        </div>
                      ))}
                    </div>
                    <p className="xs subtle l-mt8">
                      {jurisdictionId === null
                        ? OFFERS_JURISDICTION_NOTE
                        : OFFERS_NOTE}
                    </p>
                  </>
                )}
                <p className="lbl-sm l-mt22">Open times</p>
                {jurisdictionId === null ? (
                  <p className="sm muted l-mt6">{PROFILE_JURISDICTION_NOTE}</p>
                ) : profile.windows.length === 0 ? (
                  <p className="sm muted l-mt6">{NO_WINDOWS}</p>
                ) : (
                  <>
                    <ul className="stack divide l-mt6">
                      {profile.windows.map((window) => (
                        <li className="sm l-p9-0" key={window.startsAt}>
                          {/* DEV-001 pass 3 (C-PROF-2): in the viewer's zone. */}
                          <LocalTime at={window.startsAt} style="day-time" />
                          {" to "}
                          <LocalTime at={window.endsAt} style="time" />
                        </li>
                      ))}
                    </ul>
                    <p className="xs subtle l-mt8">{WINDOWS_NOTE}</p>
                  </>
                )}
                <a className="link sm l-mt22" href={directory}>
                  Back to the directory
                </a>
              </div>
            )}
          </aside>
        </div>
      </section>
    </SitePage>
  );
}
