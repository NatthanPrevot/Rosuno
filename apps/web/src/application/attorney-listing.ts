// The attorney's own public listing, per licensed jurisdiction (DEV-001 pass
// 11; the owner's UI/UX design, Attorney.dc.html Overview "To finish",
// Availability "What clients see" and "Times a client can pick"; PASS3
// A-PROF-1, A-PRICE-1 and A-AVL-2).
//
// Two existing reads, each deciding access again, and nothing else: the
// attorney's own professional setup (the trusted session, the request's own
// Auth user, its active User and its own Attorney Profile: the stage, the
// licensed jurisdictions with their waitlist state and the recorded
// eligibility determinations), then, once the profile is approved, for each
// licensed jurisdiction the public profile read exactly as a visitor's page
// makes it (public_attorney_profile and public_attorney_offers: whether the
// profile is listed there, its offered windows and its listed prices). No
// new database read: what a visitor sees is read as a visitor reads it, so
// nothing is shown to the attorney that the public profile does not show.
// It never throws.

import {
  resolveProfessionalSetup,
  type AttorneyProfessionalSources,
  type EligibilityView,
} from "./attorney-professional.ts";
import {
  resolveAttorneyProfile,
  type DiscoverySources,
  type ProfileView,
} from "./discovery.ts";
import type { ProfileState } from "./professional-records.ts";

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
        }),
      ),
    );
    return Object.freeze({
      status: "ready",
      attorneyId: setup.attorneyId,
      stage: setup.stage,
      eligibility: setup.eligibility,
      listings: Object.freeze(listings),
    });
  } catch {
    return UNAVAILABLE;
  }
}

// Whether the public profile read says the profile is listed.
export function isListed(listing: OwnListing): boolean {
  return listing.profile?.status === "ready";
}

// What the attorney's own records say about a jurisdiction where the profile
// is not listed, from facts the setup already answered (never a guess at the
// public read's reasons): the jurisdiction is not open yet, or no recorded
// determination says the attorney is eligible there. Null when neither fact
// explains it.
export type NotListedFact =
  | { readonly kind: "waitlist" }
  | { readonly kind: "no-determination" }
  | {
      readonly kind: "determination";
      readonly result: EligibilityView["result"];
      readonly evaluatedAt: string;
    };

export function notListedFactOf(
  listing: OwnListing,
  eligibility: readonly EligibilityView[],
): NotListedFact | null {
  if (listing.waitlist) {
    return Object.freeze({ kind: "waitlist" });
  }
  const recorded = eligibility.find(
    (entry) =>
      entry.jurisdiction === listing.jurisdiction &&
      entry.context === "Jurisdiction",
  );
  if (recorded === undefined) {
    return Object.freeze({ kind: "no-determination" });
  }
  if (recorded.result !== "eligible") {
    return Object.freeze({
      kind: "determination",
      result: recorded.result,
      evaluatedAt: recorded.evaluatedAt,
    });
  }
  return null;
}
