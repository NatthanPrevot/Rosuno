// The public attorney profile and its booking panel, shared by the page of a
// direct link and the dialog opened over a list (DEV-001 release 6, pass
// 17b; the owner's directive: the expanded profile layout, independent
// profile and booking-panel scrolling, the calendar, date and available-time
// selection, from real authorized data only).
//
// Rendered on the server for every request. The profile, the public offers,
// the jurisdiction's lengths and types and the first bookable start are the
// database's own allowlisted answers (the discovery use case), the published
// reviews come through the public review sources only, and the published
// photo through the one public photo read. The booking panel is the
// reference's client state machine (BookingPanel): its start times come from
// the first-party route handler, its Continue posts to the booking
// continuation's server action with the selection's own checked fields for
// each path the attorney offers now; nothing is requested, held or stored
// here. A profile opened from a result carries that result's directory
// context (practice area, availability filter, page), which the selection
// records as the filters the client saw; without one (a direct link) the
// path is the filter, on the first page (owner decision D1 interim). The
// panel's own choice (book, length, type, date, time) opens it as chosen.
// An attorney listed with no bookable start in the horizon is never offered
// to schedule, and one who is not available now never to talk now
// (listing is not booking readiness).

import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { resolvePublicPhotoPaths } from "../../../../src/application/attorney-photo.ts";
import {
  directoryPathOf,
  profileContextOf,
  profileSelectionOf,
  selectionFields,
} from "../../../../src/application/discovery.ts";
import { ShareProfile } from "../../../../src/presentation/share-profile.tsx";
import { readProfileForLink } from "./profile-read.ts";
import { resolvePublicReviews } from "../../../../src/application/reviews.ts";
import { slotInstantOf } from "../../../../src/application/sign-in-continuation.ts";
import { PUBLIC_REVIEW_SOURCES } from "../../../../src/infrastructure/consultations/completion-adapter.ts";
import { logRequestEvent } from "../../../../src/infrastructure/observability/request-log.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import {
  AttorneyProfile,
  type ProfileFrame,
} from "../../../../src/presentation/attorney-profile.tsx";
import {
  panelLengthsOf,
  panelTypesOf,
} from "../../../../src/presentation/booking-options.ts";
import {
  BookingPanel,
  type PanelInitial,
} from "../../../../src/presentation/booking-panel.tsx";
import { Alert } from "../../../../src/presentation/design-system.tsx";
import { continueBookingAction } from "./actions.ts";
import { LiveRefresh } from "../../../../src/presentation/live-refresh.tsx";
import { PRESENCE_REFRESH_SECONDS } from "../../../../src/presentation/timing.ts";

type QueryValue = string | string[] | undefined;

export type ProfileQuery = {
  readonly jurisdiction?: QueryValue;
  readonly practice_area?: QueryValue;
  readonly availability?: QueryValue;
  readonly page?: QueryValue;
  readonly modality?: QueryValue;
  readonly duration?: QueryValue;
  readonly max_price?: QueryValue;
  // The booking panel's own choice (DEV-001 pass 10: the tab; DEV-001
  // release 6, pass 17b: the length, type, date and exact time).
  readonly book?: QueryValue;
  readonly length?: QueryValue;
  readonly type?: QueryValue;
  readonly date?: QueryValue;
  readonly time?: QueryValue;
};

const one = (value: QueryValue): string | null =>
  typeof value === "string" ? value : null;

// The panel's choice from the address, each value checked (anything else is
// no choice; the panel then asks).
export function panelInitialOf(query: ProfileQuery): PanelInitial {
  const book = one(query.book);
  const length = one(query.length);
  const type = one(query.type);
  const date = one(query.date);
  const time = one(query.time);
  return Object.freeze({
    tab: book === "instant" || book === "scheduled" ? book : null,
    length:
      length !== null &&
      /^[1-9][0-9]{0,3}$/.test(length) &&
      Number(length) <= 1440
        ? Number(length)
        : null,
    type: type !== null && /^[a-z][a-z0-9_]{1,31}$/.test(type) ? type : null,
    date:
      date !== null && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date) ? date : null,
    slot: slotInstantOf(time),
  });
}

export async function ProfileScreen({
  attorney,
  query,
  frame,
  title,
  close,
  unavailable,
  before,
  bookmark,
}: {
  readonly attorney: string;
  readonly query: ProfileQuery;
  readonly frame: Exclude<ProfileFrame, "preview">;
  // The caller's own title element.
  readonly title: (name: string) => ReactNode;
  // The dialog's close control (the dialog frame only).
  readonly close?: ReactNode;
  // What the caller draws when the profile cannot be shown.
  readonly unavailable: ReactNode;
  // What the page draws above the profile (its breadcrumb), with the
  // attorney's name and the directory the profile was opened from.
  readonly before?: (name: string, directoryHref: string) => ReactNode;
  // DEV-001 (Saved attorneys): the Save control for the attorney in the
  // jurisdiction the profile shows, drawn by the caller that knows who is
  // looking (a client, a visitor to sign in, or nobody).
  readonly bookmark?: (
    attorneyId: string,
    jurisdictionId: string,
    name: string,
    path: string,
  ) => ReactNode;
}) {
  const { jurisdiction, ...seen } = query;
  // DEV-001 release 6 staging fixes (L1): a direct link resolves to the
  // attorney's one listed jurisdiction.
  const view = await readProfileForLink(attorney, jurisdiction);
  if (view.status === "not-found") {
    notFound();
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "discovery.view_unavailable", {
      route: "/attorneys/[attorney]",
      outcome: view.status,
    });
    return <>{unavailable}</>;
  }
  const { profile, jurisdictionId, offers } = view;
  const [reviews, photos] = await Promise.all([
    resolvePublicReviews(PUBLIC_REVIEW_SOURCES, attorney),
    resolvePublicPhotoPaths(ATTORNEY_PHOTO_SOURCES, [attorney]),
  ]);
  // DEV-001 pass 15c: the attorney's display name as recorded, never its
  // first word.
  const name = profile.displayName;
  const context = profileContextOf(
    {
      practice_area: seen.practice_area,
      availability: seen.availability,
      page: seen.page,
      modality: seen.modality,
      duration: seen.duration,
      max_price: seen.max_price,
    },
    jurisdictionId,
  );
  const directory =
    context !== null
      ? directoryPathOf(context)
      : jurisdictionId === null
        ? "/find-an-attorney"
        : `/find-an-attorney?jurisdiction=${jurisdictionId}`;
  // Booking readiness, not listing: talking now needs the attorney available
  // now and an offer; scheduling needs a bookable start and an offer.
  const talkNow =
    jurisdictionId !== null && profile.availableNow && offers.length > 0;
  const schedule =
    jurisdictionId !== null && view.nextStart !== null && offers.length > 0;
  const panel =
    jurisdictionId === null ? null : (
      <BookingPanel
        name={name}
        attorneyId={attorney}
        jurisdictionId={jurisdictionId}
        offers={offers}
        lengths={panelLengthsOf(view.options?.durations ?? null, offers)}
        types={panelTypesOf(view.options?.modalities ?? null, offers)}
        talkNow={talkNow}
        schedule={schedule}
        nextOpening={view.nextStart}
        talkLengths={view.talkLengths}
        attorneyZone={profile.schedulingZone}
        holdPeriod={view.holdPeriod}
        initial={panelInitialOf(query)}
        continuation={{
          kind: "action",
          action: continueBookingAction,
          fields: {
            instant: talkNow
              ? selectionFields(
                  profileSelectionOf(
                    attorney,
                    jurisdictionId,
                    context,
                    "instant",
                  ),
                )
              : null,
            scheduled: schedule
              ? selectionFields(
                  profileSelectionOf(
                    attorney,
                    jurisdictionId,
                    context,
                    "scheduled",
                  ),
                )
              : null,
          },
        }}
        syncAddress
      />
    );
  return (
    <>
      {/* DEV-001 release 6 (pass 18b): "Available now" and Talk now follow
          the server while the profile is open (one fresh server render every
          30 seconds while the tab is visible; the panel keeps its choice). */}
      <LiveRefresh seconds={PRESENCE_REFRESH_SECONDS} />
      {before === undefined ? null : before(name, directory)}
      <AttorneyProfile
        frame={frame}
        titleId={frame === "modal" ? "profile-dialog-title" : "profile-title"}
        title={title(name)}
        share={
          jurisdictionId === null ? null : (
            <ShareProfile
              path={`/attorneys/${attorney}?jurisdiction=${jurisdictionId}`}
              name={name}
              text={
                profile.practiceAreas[0] === undefined
                  ? `${name} on Rosuno`
                  : `${name}, ${profile.practiceAreas[0]} attorney on Rosuno`
              }
            />
          )
        }
        bookmark={
          bookmark === undefined || jurisdictionId === null
            ? null
            : bookmark(
                attorney,
                jurisdictionId,
                name,
                `/attorneys/${attorney}?jurisdiction=${jurisdictionId}`,
              )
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
          nextOpening: view.nextStart,
          schedulingZone: profile.schedulingZone,
          offers,
          photoUrl: photos.get(attorney) ?? null,
          reviews,
        }}
        booking={{
          jurisdictionKnown: jurisdictionId !== null,
          // L1: listed in several jurisdictions, the profile asks which.
          choices:
            jurisdictionId === null
              ? profile.jurisdictions.map((j) => ({
                  href: `/attorneys/${attorney}?jurisdiction=${j.id}`,
                  label: j.name,
                }))
              : [],
          directoryHref: directory,
          panel,
          close,
        }}
      />
    </>
  );
}

export function ProfileUnavailable() {
  return (
    <Alert tone="error" title="Something went wrong" role="alert">
      This profile could not be shown right now. Please try again later.
    </Alert>
  );
}
