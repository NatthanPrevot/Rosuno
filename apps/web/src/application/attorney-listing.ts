// The attorney's own public listing, per licensed jurisdiction (DEV-001 pass
// 11; the owner's UI/UX design, Attorney.dc.html Overview "To finish",
// Availability "What clients see" and "Times a client can pick"; PASS3
// A-PROF-1, A-PRICE-1 and A-AVL-2).
//
// Existing reads, each deciding access again, and nothing else: the
// attorney's own professional setup (the trusted session, the request's own
// Auth user, its active User and its own Attorney Profile: the stage, the
// licensed jurisdictions with their waitlist state and the recorded
// eligibility determinations), then, once the profile is approved, for each
// licensed jurisdiction the public profile read exactly as a visitor's page
// makes it (public_attorney_profile and public_attorney_offers: its offered
// windows and its listed prices), so nothing is shown to the attorney that
// the public profile does not show.
//
// DEV-001 release 4: and the attorney's own listing readiness
// (attorney_listing_readiness, 20261209010000): whether the profile is
// listed in each jurisdiction now, by the directory's own rule, and the live
// facts that keep it from being listed there (never a recorded determination,
// which listing does not use). Whether a listing is listed is the readiness
// read's answer when it could be made, else the public profile read's.
// It never throws.

import {
  resolveListingReadiness,
  resolveProfessionalSetup,
  type AttorneyProfessionalSources,
  type EligibilityView,
} from "./attorney-professional.ts";
import {
  resolveAttorneyProfile,
  type DiscoverySources,
  type ProfileView,
} from "./discovery.ts";
import {
  listedAnywhere,
  listingGapsOf,
  type JurisdictionReadiness,
  type ListingGap,
} from "./listing-readiness.ts";
import type { ProfileState } from "./professional-records.ts";
import type { StepUpRequired } from "./session-assurance.ts";

// The most jurisdictions a public profile lists (public_attorney_profile's
// own bound), so the most public reads one listing asks.
export const MAX_OWN_LISTINGS = 20;

export type OwnListing = {
  readonly jurisdictionId: string;
  // The jurisdiction as the professional setup names it.
  readonly jurisdiction: string;
  readonly waitlist: boolean;
  // The public profile read in this jurisdiction (after approval only):
  // "ready" is listed; anything else is not, or could not be read.
  readonly profile: ProfileView | null;
  // DEV-001 release 4: the jurisdiction's listing readiness, or null when
  // the readiness read could not be made (or did not answer it).
  readonly readiness: JurisdictionReadiness | null;
};

export type OwnListingsView =
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" }
  | { readonly status: "no-application" }
  | {
      readonly status: "ready";
      readonly attorneyId: string;
      readonly stage: ProfileState;
      readonly eligibility: readonly EligibilityView[];
      readonly listings: readonly OwnListing[];
      // DEV-001 release 4: the licences by id (their numbers), for naming
      // the record a gap concerns.
      readonly licenses: readonly {
        readonly id: string;
        readonly jurisdictionId: string;
        readonly licenseNumber: string;
      }[];
    };

const UNAVAILABLE = Object.freeze({ status: "unavailable" } as const);

export async function resolveOwnListings(
  professional: AttorneyProfessionalSources,
  discovery: Pick<DiscoverySources, "reads">,
): Promise<OwnListingsView> {
  try {
    const setup = await resolveProfessionalSetup(professional);
    if (setup.status !== "ready") {
      return setup;
    }
    const licensed = [
      ...new Map(
        setup.licenses.map((license) => [
          license.jurisdictionId,
          { jurisdiction: license.jurisdiction, waitlist: license.waitlist },
        ]),
      ),
    ].slice(0, MAX_OWN_LISTINGS);
    const approved = setup.stage === "approved";
    const readiness = await resolveListingReadiness(professional);
    const rows = readiness.status === "ready" ? readiness.rows : [];
    const listings = await Promise.all(
      licensed.map(async ([jurisdictionId, { jurisdiction, waitlist }]) =>
        Object.freeze({
          jurisdictionId,
          jurisdiction,
          waitlist,
          profile: approved
            ? await resolveAttorneyProfile(
                discovery,
                setup.attorneyId,
                jurisdictionId,
              )
            : null,
          readiness:
            rows.find((row) => row.jurisdictionId === jurisdictionId) ?? null,
        }),
      ),
    );
    return Object.freeze({
      status: "ready",
      attorneyId: setup.attorneyId,
      stage: setup.stage,
      eligibility: setup.eligibility,
      listings: Object.freeze(listings),
      licenses: Object.freeze(
        setup.licenses.map((license) =>
          Object.freeze({
            id: license.id,
            jurisdictionId: license.jurisdictionId,
            licenseNumber: license.licenseNumber,
          }),
        ),
      ),
    });
  } catch {
    return UNAVAILABLE;
  }
}

// Whether the profile is listed: the readiness read's answer (the directory's
// own rule, now), else whether the public profile read shows it.
export function isListed(listing: OwnListing): boolean {
  return listing.readiness !== null
    ? listing.readiness.listed
    : listing.profile?.status === "ready";
}

// DEV-001 release 4: what keeps a jurisdiction where the profile is not
// listed from listing it, from the readiness read's own facts; null when the
// readiness read could not answer it (never a guess).
export function notListedGapsOf(
  listing: OwnListing,
): readonly ListingGap[] | null {
  return listing.readiness === null ? null : listingGapsOf(listing.readiness);
}

// DEV-001 release 5 (pass 16e; hosted E2E D2): the Overview's listing
// status, from the same listings the Public profile's "Listing and what to
// finish" card shows (the readiness read, else the public profile read):
// the jurisdictions where the profile is listed now, and each one where it
// is not with what keeps it unlisted (null when the readiness read could not
// answer it; never a guess). Null when the listings could not be read.
export type ListingSummary = {
  readonly listed: readonly OwnListing[];
  readonly notListed: readonly {
    readonly listing: OwnListing;
    readonly gaps: readonly ListingGap[] | null;
  }[];
};

export function listingSummaryOf(
  view: OwnListingsView | null,
): ListingSummary | null {
  if (view === null || view.status !== "ready") {
    return null;
  }
  return Object.freeze({
    listed: Object.freeze(view.listings.filter(isListed)),
    notListed: Object.freeze(
      view.listings
        .filter((listing) => !isListed(listing))
        .map((listing) =>
          Object.freeze({ listing, gaps: notListedGapsOf(listing) }),
        ),
    ),
  });
}

// DEV-001 release 4: whether the attorney is listed anywhere now, for the
// workspace's Talk Now switch (the readiness read; it changes nothing).
export type ListingStatusState =
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" }
  | { readonly status: "no-application" }
  | {
      readonly status: "ready";
      readonly approved: boolean;
      readonly listed: boolean;
    }
  | StepUpRequired;

export async function resolveListingStatus(
  professional: AttorneyProfessionalSources,
): Promise<ListingStatusState> {
  const readiness = await resolveListingReadiness(professional);
  if (readiness.status !== "ready") {
    return readiness;
  }
  return Object.freeze({
    status: "ready",
    approved: readiness.stage === "approved",
    listed: listedAnywhere(readiness.rows),
  });
}
