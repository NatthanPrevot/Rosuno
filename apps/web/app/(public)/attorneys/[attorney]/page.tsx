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
//
// DEV-001 release 6 (pass 17b; the owner's directive: the expanded profile
// layout with independent profile and booking-panel scrolling, the calendar,
// date and available-time selection; decision register row 39): opened from
// Browse or Home the profile is the reference's dialog over the list (the
// intercepting route app/@modal/(.)attorneys/[attorney]); a direct link
// opens this page, whose profile frame keeps a fixed height so the profile
// and its booking panel still scroll on their own. Both draw the shared
// ProfileScreen: the panel is client state with the database's own bookable
// start times, and its Continue carries exactly the choice to the booking
// continuation (sign-in when needed, then the Review).

import type { Metadata } from "next";
import { connection } from "next/server";

import { getShellView } from "../../../../src/application/shell.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../../src/infrastructure/identity/server-session-source.ts";
import { AppLink } from "../../../../src/presentation/design-system.tsx";
import { SitePage } from "../../../../src/presentation/site-chrome.tsx";
import { signOut } from "../../../sign-in/actions.ts";
import { configuredPublicOrigin } from "../../../../src/infrastructure/environment/public-origin.ts";
import { attorneyProfileData } from "../../../../src/application/structured-data.ts";
import { structuredDataContext } from "../../../../src/infrastructure/environment/structured-data-context.ts";
import { StructuredData } from "../../../../src/presentation/structured-data.tsx";
import { readProfileForLink } from "./profile-read.ts";
import { bookmarksFor } from "../../../saved-bookmarks.tsx";
import { siteSessionFor } from "../../../site-session.ts";
import {
  ProfileScreen,
  ProfileUnavailable,
  type ProfileQuery,
} from "./profile-screen.tsx";

// The tab, history, bookmarks and link previews name the attorney (their
// public name, first practice area and headline, as the profile shows them);
// anything not readable keeps the generic title.
export async function generateMetadata({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly attorney: string }>;
  readonly searchParams: Promise<ProfileQuery>;
}): Promise<Metadata> {
  const { attorney } = await params;
  const { jurisdiction } = await searchParams;
  const view = await readProfileForLink(attorney, jurisdiction);
  if (view.status !== "ready") {
    return { title: "Attorney profile" };
  }
  const { displayName, practiceAreas, headline } = view.profile;
  const area = practiceAreas[0] ?? null;
  const title = area === null ? displayName : `${displayName} · ${area}`;
  const description =
    headline ?? `Book a video or audio consultation with ${displayName}.`;
  const canonical =
    view.jurisdictionId === null
      ? `/attorneys/${attorney}`
      : `/attorneys/${attorney}?jurisdiction=${view.jurisdictionId}`;
  return {
    metadataBase: configuredPublicOrigin() ?? undefined,
    title,
    description,
    alternates: { canonical },
    openGraph: { title, description, url: canonical, type: "profile" },
  };
}

export default async function AttorneyProfilePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly attorney: string }>;
  readonly searchParams: Promise<ProfileQuery>;
}) {
  await connection();
  const { attorney } = await params;
  const query = await searchParams;
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  // DEV-001 pass 15c: a staff member's header offers the staff workspace.
  const session = await siteSessionFor(shell);
  const bookmarks = await bookmarksFor(shell);
  // DEV-001: factual structured data from the same single profile read the
  // metadata and the screen draw from (production only).
  const read = await readProfileForLink(attorney, query.jurisdiction);
  const structured =
    read.status === "ready"
      ? attorneyProfileData(structuredDataContext(), {
          displayName: read.profile.displayName,
          practiceAreas: read.profile.practiceAreas,
          headline: read.profile.headline,
          path:
            read.jurisdictionId === null
              ? `/attorneys/${attorney}`
              : `/attorneys/${attorney}?jurisdiction=${read.jurisdictionId}`,
        })
      : null;
  return (
    <SitePage session={session} signOut={signOut}>
      <StructuredData data={structured} />
      <section className="wrap pg l-pt28 rz-section-end rz-profile">
        <ProfileScreen
          attorney={attorney}
          query={query}
          frame="page"
          bookmark={(attorneyId, jurisdictionId, name, path) =>
            bookmarks("profile", attorneyId, jurisdictionId, name, path)
          }
          before={(name, directoryHref) => (
            <nav className="crumbs" aria-label="Breadcrumb">
              <AppLink href="/">Home</AppLink>
              <span aria-hidden="true">/</span>
              <AppLink href={directoryHref}>Find an attorney</AppLink>
              <span aria-hidden="true">/</span>
              <span className="l-cink" aria-current="page">
                {name}
              </span>
            </nav>
          )}
          title={(name) => (
            <h1
              className="h2 l-fs32-mt12"
              data-rz="profile.title"
              id="profile-title"
            >
              {name}
            </h1>
          )}
          unavailable={
            <>
              <h1
                className="h2 l-fs40"
                data-rz="profile.title"
                id="profile-title"
              >
                Attorney profile
              </h1>
              <div className="l-mt24">
                <ProfileUnavailable />
              </div>
            </>
          }
        />
      </section>
    </SitePage>
  );
}
