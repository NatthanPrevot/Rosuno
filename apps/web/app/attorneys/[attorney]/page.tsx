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
//
// DEV-001 release 4 (pass 15c; the owner's directive: the attorney profile
// and booking experience as designed, Profile.dc.html): the profile and its
// panel are the shared presentation (src/presentation/attorney-profile.tsx),
// which the attorney's own profile editor also uses as its live preview:
// the next-opening pill, the consultation types, Licensing, the published
// reviews with their stars (the database's own ratings), the lengths and
// fees in two columns, the next opening in the Schedule choice and, on a
// phone, a sticky bar to the panel. The separate list of open times left
// the panel (the Schedule tab's calendar shows them). The attorney is named
// by the display name as recorded, never its first word. The reads, the
// selection, its checks and every address are unchanged.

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
import { AttorneyProfile } from "../../../src/presentation/attorney-profile.tsx";
import { Alert, AppLink } from "../../../src/presentation/design-system.tsx";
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
  const [reviews, photos] = await Promise.all([
    resolvePublicReviews(PUBLIC_REVIEW_SOURCES, attorney),
    resolvePublicPhotoPaths(ATTORNEY_PHOTO_SOURCES, [attorney]),
  ]);
  // DEV-001 pass 15c: the attorney's display name as recorded, never its
  // first word.
  const name = profile.displayName;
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
          <AppLink href="/">Home</AppLink>
          <span aria-hidden="true">/</span>
          <AppLink href={directory}>Find an attorney</AppLink>
          <span aria-hidden="true">/</span>
          <span className="l-cink" aria-current="page">
            {name}
          </span>
        </nav>
        {/* DEV-001 pass 15c: the shared public profile (the profile editor's
            preview is the same component), from the public reads' own
            answers; the panel's tabs, choices and form are this profile's
            own addresses and the selection page's plain GET form. */}
        <AttorneyProfile
          titleId="profile-title"
          title={
            <h1
              className="h2 l-fs32-mt12"
              data-rz="profile.title"
              id="profile-title"
            >
              {name}
            </h1>
          }
          content={{
            name,
            headline: profile.headline,
            bio: profile.bio,
            yearsExperience: profile.yearsExperience,
            practiceAreas: profile.practiceAreas,
            areaDetails: view.areaDetails,
            licensedIn: profile.jurisdictions.map((j) => j.name),
            availableNow: profile.availableNow,
            nextOpening: profile.windows[0]?.startsAt ?? null,
            offers,
            photoUrl: photos.get(attorney) ?? null,
            reviews,
          }}
          booking={{
            jurisdictionKnown: jurisdictionId !== null,
            talkNowHref: talkNow === null ? null : tabHref("instant"),
            scheduleHref: schedule === null ? null : tabHref("scheduled"),
            current: booking === null ? null : book,
            directoryHref: directory,
            form:
              booking !== null && book !== null ? (
                <ProfileBookingForm
                  action={SELECTION_PATH}
                  fields={selectionFields(booking)}
                  path={book}
                  name={name}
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
              ) : null,
          }}
        />
      </section>
    </SitePage>
  );
}
