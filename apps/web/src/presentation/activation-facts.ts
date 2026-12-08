// The checklist's facts from the attorney pages' own reads (DEV-001 release
// 6, pass 18a). Presentation only: the listing readiness read's gaps, worded
// by listing-labels.ts, are split by who acts (a gap with a link is the
// attorney's; one without is Rosuno's: never offered as an attorney task),
// the practice-area overview gives the reviews and the approved areas
// Rosuno no longer offers (hosted E2E r119 D2), and the photo read its
// state. Configuration states (the waitlist, a paused jurisdiction, no
// policy yet) are left to the listing line: they are never an action.

import {
  checklistOf,
  type Checklist,
  type ChecklistStage,
  type InformationItem,
  type VerificationFacts,
} from "../application/activation-checklist.ts";
import type { OwnPhotoView } from "../application/attorney-photo.ts";
import {
  listingGapsOf,
  type JurisdictionReadiness,
} from "../application/listing-readiness.ts";
import type { MarketplaceActivation } from "../application/marketplace-activation.ts";
import type { PracticeAreaOverview } from "../application/practice-areas.ts";
import { gapText, SUPPORT_HREF } from "./listing-labels.ts";

const STAFF_KINDS = new Set(["license", "insurance", "discipline"]);

export function verificationFactsOf(
  rows: readonly JurisdictionReadiness[] | null,
  options: {
    readonly approved: boolean;
    readonly listable: readonly string[];
    readonly licenseNumber: (id: string) => string | null;
    readonly jurisdictionName: (id: string) => string;
  },
): VerificationFacts | null {
  if (rows === null) {
    return null;
  }
  const waiting = new Map<
    string,
    { key: string; title: string; detail: string }
  >();
  const yours = new Map<
    string,
    { key: string; title: string; detail: string; href: string; action: string }
  >();
  for (const row of rows) {
    if (row.listed || options.listable.includes(row.jurisdictionId)) {
      continue;
    }
    for (const gap of listingGapsOf(row)) {
      if (!STAFF_KINDS.has(gap.kind)) {
        continue;
      }
      const text = gapText(gap, {
        jurisdiction: options.jurisdictionName(row.jurisdictionId),
        approved: options.approved,
        licenseNumber: options.licenseNumber,
      });
      const key = `${gap.kind}-${text.title}`;
      if (
        text.href !== null &&
        text.action !== null &&
        text.href !== SUPPORT_HREF
      ) {
        yours.set(key, {
          key,
          title: text.title,
          detail: text.detail,
          href: text.href,
          action: text.action,
        });
      } else {
        waiting.set(key, { key, title: text.title, detail: text.detail });
      }
    }
  }
  const factor = (row: JurisdictionReadiness, name: string) =>
    row.factors.find((entry) => entry.factor === name);
  return Object.freeze({
    waiting: Object.freeze([...waiting.values()]),
    yours: Object.freeze([...yours.values()]),
    insuranceRequired: rows.some((row) => {
      const insurance = factor(row, "insurance");
      return insurance !== undefined && insurance.outcome !== "not_required";
    }),
    licenceVerified: rows.some(
      (row) => factor(row, "license")?.outcome === "pass",
    ),
  });
}

export function practiceAreaFactsOf(overview: PracticeAreaOverview) {
  if (overview.status !== "ready") {
    return null;
  }
  const offered = new Set(overview.practiceAreas.map((area) => area.value));
  const approved = overview.memberships.filter(
    (membership) => membership.status === "authorised",
  );
  return Object.freeze({
    pending: overview.memberships.filter(
      (membership) => membership.status === "requested",
    ).length,
    approved: approved.length,
    retired: Object.freeze([
      ...new Set(
        approved
          .filter((membership) => !offered.has(membership.practiceAreaId))
          .map((membership) => membership.practiceArea),
      ),
    ]),
  });
}

export function photoFactOf(
  photo: OwnPhotoView | null,
): "none" | "pending" | "published" | "rejected" | "not-offered" | null {
  if (photo === null || photo.status !== "ready") {
    return null;
  }
  if (photo.photo !== null) {
    return photo.photo.state === "pending_review"
      ? "pending"
      : photo.photo.state;
  }
  return photo.configuration.outcome === "selected" ? "none" : "not-offered";
}

// ---------------------------------------------------------------------------
// The whole checklist from the pages' own reads.
// ---------------------------------------------------------------------------

type SetupLike =
  | {
      readonly status: "ready";
      readonly details: {
        readonly displayName: string;
        readonly headline: string;
        readonly bio: string;
      };
      readonly licenses: readonly {
        readonly id: string;
        readonly jurisdictionId: string;
        readonly jurisdiction: string;
        readonly licenseNumber: string;
      }[];
    }
  | { readonly status: string };

type OffersLike =
  | {
      readonly status: "ready";
      readonly options: unknown;
      readonly current: readonly unknown[];
    }
  | { readonly status: string };

export function feesFactOf(
  offers: OffersLike | null,
): "set" | "not-set" | "locked" | null {
  if (offers === null || offers.status !== "ready" || !("current" in offers)) {
    return null;
  }
  return offers.options === null
    ? "locked"
    : offers.current.length > 0
      ? "set"
      : "not-set";
}

export function checklistFromReads({
  stage,
  setup,
  rows,
  areas,
  offers,
  hours,
  responseHours,
  photo,
  twoStep,
  activation,
  informationItems = [],
  configuredPending = 0,
}: {
  readonly stage: ChecklistStage;
  readonly setup: SetupLike;
  readonly rows: readonly JurisdictionReadiness[] | null;
  readonly areas: PracticeAreaOverview;
  readonly offers: OffersLike | null;
  readonly hours: boolean | null;
  readonly responseHours?:
    "confirmed" | "unconfirmed" | "not-applicable" | null;
  readonly photo: OwnPhotoView | null;
  readonly twoStep: "on" | "off" | "unknown";
  readonly activation: MarketplaceActivation | null;
  readonly informationItems?: readonly InformationItem[];
  readonly configuredPending?: number;
}): Checklist {
  const ready = setup.status === "ready" && "details" in setup ? setup : null;
  const approved = stage === "approved";
  const names = new Map(
    (ready?.licenses ?? []).map((license) => [
      license.jurisdictionId,
      license.jurisdiction,
    ]),
  );
  const jurisdictionName = (id: string) => names.get(id) ?? "a jurisdiction";
  const listable =
    activation !== null && activation.status === "ready"
      ? activation.listable
      : [];
  const profileHref = approved
    ? "/attorney/professional#profile-studio"
    : "/attorney/professional?section=about";
  return checklistOf({
    stage,
    informationItems,
    profileHref,
    photoHref: approved
      ? "/attorney/professional?tab=photo#profile-studio"
      : "/attorney/professional?section=about&tab=photo",
    profile:
      ready === null
        ? null
        : {
            name: ready.details.displayName.trim() !== "",
            headline: ready.details.headline.trim() !== "",
            bio: ready.details.bio.trim() !== "",
          },
    photo: photoFactOf(photo),
    fees: feesFactOf(offers),
    hours,
    responseHours,
    twoStep,
    configuredPending,
    verification: verificationFactsOf(rows, {
      approved,
      listable,
      licenseNumber: (id) =>
        ready?.licenses.find((license) => license.id === id)?.licenseNumber ??
        null,
      jurisdictionName,
    }),
    practiceAreas: practiceAreaFactsOf(areas),
    activation,
    jurisdictionName,
  });
}
