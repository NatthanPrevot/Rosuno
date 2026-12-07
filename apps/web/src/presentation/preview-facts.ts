// What the profile editor's live preview shows besides the values being
// typed (DEV-001 release 4; moved here in release 5, pass 16b, so the
// applicant workspace's "Prepare your profile" and the approved attorney's
// Public profile build it the same way).
//
// Presentation only, from the page's own reads: the jurisdiction the card
// names and the public profile read's own facts where the profile is
// listed (else the approved practice areas there, no availability and no
// offers), the published photo only, and the facts Rosuno manages. Nothing
// here makes the profile public or says it is: an unlisted profile's
// preview is marked "not shown to clients" by the editor itself.

import type { resolveOwnPhoto } from "../application/attorney-photo.ts";
import type { resolveProfessionalSetup } from "../application/attorney-professional.ts";
import type { resolveAttorneyProfile } from "../application/discovery.ts";
import type { resolvePracticeAreaOverview } from "../application/practice-areas.ts";
import type {
  AttorneyCardDetails,
  AttorneyCardFocus,
} from "./attorney-card.tsx";
import type { AttorneyProfileContent } from "./attorney-profile.tsx";

export type PreviewFacts = {
  readonly attorneyId: string;
  readonly jurisdiction: string;
  readonly profileHref: string | null;
  readonly practiceAreas: readonly string[];
  readonly availableNow: boolean;
  readonly scheduledAvailability: boolean;
  readonly details: AttorneyCardDetails | null;
  // DEV-001 release 6 (pass 17b2): the card's focus: where the profile is
  // listed the public read's practice areas with their specializations,
  // else the approved memberships there with the specializations held.
  readonly focus?: readonly AttorneyCardFocus[];
  readonly photoUrl: string | null;
  readonly listed: boolean;
  // Facts Rosuno manages (changed only through verification).
  readonly managed: readonly (readonly [string, string])[];
  // DEV-001 pass 15c: for the full profile (the public page's own
  // component): where the profile is listed (else the licences on file) and
  // each practice area's specializations, when read.
  readonly licensedIn?: readonly string[];
  readonly areaDetails?: AttorneyProfileContent["areaDetails"];
};

type ReadyView = Extract<
  Awaited<ReturnType<typeof resolveProfessionalSetup>>,
  { readonly status: "ready" }
>;

export type ListedPreview = {
  readonly jurisdiction: string;
  readonly jurisdictionId: string;
  readonly view: Extract<
    Awaited<ReturnType<typeof resolveAttorneyProfile>>,
    { readonly status: "ready" }
  >;
  readonly photoUrl: string | null;
};

// A claim withdrawn after a flag is no longer on file.
const onFile = (claim: ReadyView["licenses"][number]) =>
  claim.withdrawal === undefined || claim.withdrawal === null;

export function previewFactsOf(
  view: ReadyView,
  areas: Awaited<ReturnType<typeof resolvePracticeAreaOverview>>,
  photo: Awaited<ReturnType<typeof resolveOwnPhoto>>,
  listed: ListedPreview | null,
): PreviewFacts {
  const licences = view.licenses.filter(onFile);
  const jurisdictions = [
    ...new Set(licences.map((license) => license.jurisdiction)),
  ];
  const jurisdiction =
    listed?.jurisdiction ?? jurisdictions[0] ?? "your jurisdiction";
  const jurisdictionId =
    listed?.jurisdictionId ?? licences[0]?.jurisdictionId ?? null;
  const approvedAreas =
    areas.status === "ready"
      ? areas.memberships.filter((m) => m.status === "authorised")
      : [];
  const published =
    photo.status === "ready" && photo.photo?.state === "published"
      ? photo.photo.path
      : null;
  return {
    attorneyId: view.attorneyId,
    jurisdiction,
    profileHref:
      listed === null
        ? null
        : `/attorneys/${view.attorneyId}?jurisdiction=${listed.jurisdictionId}`,
    practiceAreas:
      listed !== null
        ? listed.view.profile.practiceAreas
        : approvedAreas
            .filter((m) => m.jurisdictionId === jurisdictionId)
            .map((m) => m.practiceArea),
    availableNow: listed?.view.profile.availableNow ?? false,
    scheduledAvailability:
      listed !== null && listed.view.profile.windows.length > 0,
    details:
      listed === null
        ? null
        : {
            nextWindowStart: listed.view.profile.windows[0]?.startsAt ?? null,
            offers: listed.view.offers,
          },
    focus:
      listed !== null
        ? listed.view.areaDetails.map((area) => ({
            practiceArea: area.name,
            specializations: area.subcategories,
          }))
        : approvedAreas
            .filter((m) => m.jurisdictionId === jurisdictionId)
            .map((m) => ({
              practiceArea: m.practiceArea,
              specializations: m.heldSubcategories,
            })),
    photoUrl: listed?.photoUrl ?? published,
    listed: listed !== null,
    licensedIn:
      listed !== null
        ? listed.view.profile.jurisdictions.map((j) => j.name)
        : jurisdictions,
    areaDetails: listed?.view.areaDetails ?? [],
    managed: [
      [
        "Licensed in",
        jurisdictions.length === 0
          ? "No licence added yet"
          : jurisdictions.join(", "),
      ],
      ...(approvedAreas.length === 0
        ? []
        : ([
            [
              "Approved practice areas",
              [...new Set(approvedAreas.map((m) => m.practiceArea))].join(", "),
            ],
          ] as const)),
      ...(view.yearsEditable
        ? []
        : ([
            [
              "Years in practice",
              view.details.yearsExperience === ""
                ? "Not provided"
                : view.details.yearsExperience,
            ],
          ] as const)),
    ],
  };
}
