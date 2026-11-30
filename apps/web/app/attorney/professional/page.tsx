// Attorney professional setup (P3-003).
//
// Rendered on the server for every request: the trusted session, a fresh
// read of the request's own Auth user, that account's active User, and its
// own Attorney Profile decide what is shown. The page reads no route
// parameter, query, header, or cookie of its own. It keeps five facts apart:
// account access, the application's profile stage, verification evidence
// for each claim, recorded Eligibility determinations, and marketplace and
// scheduling readiness, which this stage never activates. What the attorney
// enters are claims and requests for review; nothing here verifies,
// approves, authorises, or decides eligibility.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, the attorney
// workspace Public profile): the workspace frame around the design's cards
// (where the application stands, the profile details, the license and
// insurance claims, the practice-area requests and the submission), each
// holding the existing tables and forms, with the section's switch to the
// published reviews. A visitor the page does not admit sees the design's
// signed-out panel.
//
// DEV-001 (journey fixes A-APP-2, A-APP-3, A-PROF-1; hosted-test D5, D6):
// - before submission the page is "Your application" with the design's steps
//   (profile details, licences, practice areas, insurance, review and
//   submit), each marked from the claims already recorded and linking to its
//   card; under review it shows the design's status (submitted, under review,
//   decision) and that approval alone does not make the attorney visible;
// - after approval it shows, per licensed jurisdiction, whether the public
//   profile is listed (the public profile read, as a visitor sees it) with a
//   link to it, and a "To finish" list from the attorney's own fees, weekly
//   hours and Talk Now (the existing offer and schedule reads);
// - the read-only profile details show the biography too;
// - the forms that add a claim stay open after their own change, so their
//   "Saved" message stays in view.
//
// DEV-001 pass 5 (practice-area approval and expansion): the practice areas
// are managed on their own page (/attorney/practice-areas); this page shows
// a summary of the attorney's memberships and requests and links there. The
// application can be submitted once at least one practice-area request is
// drafted and every application draft is complete (or, for an application
// returned for more information, a practice area is already requested).
//
// DEV-001 pass 5 (Feature 4): a "Profile photo" card: the attorney's own
// photo (its private preview through the photo route) and its state, the
// upload with the configured acknowledgment when uploads are offered (a
// profile_photo configuration is in force), and its removal.
//
// DEV-001 pass 11 (PASS3 A-PROF-2): after approval, a preview of the
// attorney's own directory card (the shared AttorneyCard), built only from
// the public profile read the listing card already makes (in the first
// jurisdiction where the profile is listed) and the public photo read, so it
// shows exactly what a visitor's directory card shows; its booking links are
// left out.
//
// DEV-001 pass 11 (PASS3 A-APP-5; Apply.dc.html "Application history"): the
// attorney's own application steps (submitted, more information requested,
// each stage decision) with their times in the viewer's zone, from the
// database's own read of the caller's application audit events
// (attorney_application_history: never an actor, a note or a message).

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  resolveOwnPhoto,
  resolvePublicPhotoPaths,
  type PhotoState,
} from "../../../src/application/attorney-photo.ts";
import {
  resolveApplicationHistory,
  resolveProfessionalSetup,
  type ApplicationEvent,
  type ClaimVerification,
  type EligibilityView,
} from "../../../src/application/attorney-professional.ts";
import { resolveAttorneySchedule } from "../../../src/application/attorney-schedule.ts";
import { resolveAttorneyOffers } from "../../../src/application/consultation-offers.ts";
import { resolveAttorneyProfile } from "../../../src/application/discovery.ts";
import {
  applicationAreasFrom,
  resolvePracticeAreaOverview,
} from "../../../src/application/practice-areas.ts";
import type { ProfileState } from "../../../src/application/professional-records.ts";
import { DISCOVERY_SOURCES } from "../../../src/infrastructure/discovery/discovery-adapter.ts";
import { OFFER_SOURCES } from "../../../src/infrastructure/offers/consultation-offer-adapter.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { ATTORNEY_PROFESSIONAL_SOURCES } from "../../../src/infrastructure/professional/attorney-professional-adapter.ts";
import { PRACTICE_AREA_SOURCES } from "../../../src/infrastructure/professional/practice-area-adapter.ts";
import { ATTORNEY_SCHEDULE_SOURCES } from "../../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";
import { AttorneyCard } from "../../../src/presentation/attorney-card.tsx";
import { AttorneyPortrait } from "../../../src/presentation/attorney-portrait.tsx";
import {
  AttorneyGate,
  AttorneyWorkspace,
  Card,
  PROFILE_PAGES,
} from "../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  ButtonLink,
  Cluster,
  Disclosure,
  Stack,
  Status,
  Table,
  Text,
  type Tone,
} from "../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import { StickyDisclosure } from "../../../src/presentation/sticky-disclosure.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import {
  DetailsForm,
  InsuranceForm,
  LicenseForm,
  PhotoRemoveForm,
  PhotoUploadForm,
  SubmitApplicationForm,
} from "./forms.tsx";

export const metadata: Metadata = {
  title: "Professional setup",
  robots: { index: false, follow: false },
};

const STAGE_LABELS: Readonly<Record<ProfileState, string>> = {
  applicant: "Applicant (not yet submitted)",
  under_review: "Under review",
  approved: "Approved (profile stage only)",
  suspended: "Suspended",
  removed: "Removed",
};

const VERIFICATION: Readonly<
  Record<ClaimVerification, { readonly tone: Tone; readonly label: string }>
> = {
  awaiting_review: { tone: "neutral", label: "Awaiting review" },
  source_checked: { tone: "success", label: "Source check recorded" },
  needs_attention: { tone: "warning", label: "Needs attention" },
};

const ELIGIBILITY: Readonly<
  Record<
    EligibilityView["result"],
    { readonly tone: Tone; readonly label: string }
  >
> = {
  eligible: { tone: "success", label: "Eligible (recorded determination)" },
  not_eligible: { tone: "error", label: "Not eligible" },
  undetermined: { tone: "warning", label: "Not determined" },
  other: { tone: "neutral", label: "Recorded" },
};

// DEV-001 pass 5: the summary of the attorney's practice-area memberships.
const AREA_SUMMARY: Readonly<Record<string, string>> = {
  authorised: "approved",
  requested: "pending review",
  refused: "not approved",
  withdrawn: "withdrawn",
  suspended: "suspended",
  revoked: "revoked",
  other: "recorded",
};

// DEV-001 pass 5 (Feature 4): the profile photo's states.
const PHOTO_STATES: Readonly<
  Record<PhotoState, { readonly tone: Tone; readonly label: string }>
> = {
  pending_review: { tone: "neutral", label: "Waiting for Rosuno review" },
  published: { tone: "success", label: "Published" },
  rejected: { tone: "warning", label: "Not approved" },
};

function GateFrame({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <AttorneyGate titleId="professional-setup-title" title={title}>
      {children}
    </AttorneyGate>
  );
}

function dateOf(timestamp: string): string {
  return timestamp.slice(0, 10);
}

// DEV-001 pass 11 (A-APP-5): one application step in plain words.
function historyText(event: ApplicationEvent): string {
  switch (event.kind) {
    case "submitted":
      return "Application submitted";
    case "information_requested":
      return "More information requested by Rosuno review staff";
    default:
      return event.stageAfter === "approved"
        ? event.stageBefore === "suspended"
          ? "Reinstated"
          : "Approved"
        : event.stageAfter === "suspended"
          ? "Suspended"
          : event.stageAfter === "removed"
            ? "Removed"
            : "Profile stage changed";
  }
}

export default async function ProfessionalSetupPage() {
  // Setup belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/professional");
  const view = await resolveProfessionalSetup(ATTORNEY_PROFESSIONAL_SOURCES);
  if (view.status === "sign-in-required") {
    return (
      <GateFrame title="Sign in to continue">
        <Text tone="muted">
          Professional setup is available only to a signed-in account with an
          attorney application.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href="/sign-in?continuation=%2Fattorney%2Fprofessional"
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "no-application") {
    return (
      <GateFrame title="Start an application first">
        <Text tone="muted">
          This account has no attorney application yet. Start one, then return
          here to add your professional details.
        </Text>
        <Cluster>
          <ButtonLink variant="primary" href="/attorney/apply">
            Attorney application
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <GateFrame title="Professional setup not available">
        <Alert tone="warning" title="Not available" role="status">
          Professional setup is not available for this account. Any other access
          the account has is unchanged.
        </Alert>
      </GateFrame>
    );
  }
  if (view.status === "unavailable") {
    return (
      <GateFrame title="Professional setup unavailable">
        <Alert tone="error" title="Setup could not be opened" role="alert">
          Professional setup could not be opened right now, and nothing can be
          changed until it can. Please try again later.
        </Alert>
        <Cluster>
          <ButtonLink variant="tertiary" href="/attorney/dashboard">
            Attorney workspace
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  // DEV-001 pass 5: the practice areas (summary and application rule) and
  // the profile photo. DEV-001 pass 11: and the application history.
  const [areas, photo, history] = await Promise.all([
    resolvePracticeAreaOverview(PRACTICE_AREA_SOURCES),
    resolveOwnPhoto(ATTORNEY_PHOTO_SOURCES, view.attorneyId),
    resolveApplicationHistory(ATTORNEY_PROFESSIONAL_SOURCES),
  ]);
  const areasReady = applicationAreasFrom(areas);
  const applicationDrafts =
    areas.status === "ready"
      ? areas.requests.filter(
          (r) => r.state === "draft" && r.origin === "application",
        )
      : [];
  const applying = view.stage === "applicant";
  const reviewing = view.stage === "under_review";
  const approved = view.stage === "approved";
  const steps = [
    {
      label: "Profile details",
      href: "#professional-details-title",
      done:
        view.details.displayName.trim() !== "" &&
        view.details.headline.trim() !== "" &&
        view.details.bio.trim() !== "",
    },
    {
      label: "Licences",
      href: "#professional-licenses-title",
      done: view.licenses.length > 0,
    },
    {
      label: "Practice areas",
      href: "/attorney/practice-areas",
      done:
        areasReady.status === "ready" ||
        view.authorisations.some((entry) => entry.status !== "withdrawn"),
    },
    {
      label: "Insurance",
      href: "#professional-insurance-title",
      done: view.insurance.length > 0,
    },
  ];
  // After approval: whether the public profile is listed in each licensed
  // jurisdiction (the public read a visitor's page makes), and what remains.
  const licensed = [
    ...new Map(
      view.licenses.map((license) => [
        license.jurisdictionId,
        license.jurisdiction,
      ]),
    ),
  ];
  const listings = approved
    ? await Promise.all(
        licensed.map(async ([jurisdictionId, jurisdiction]) => {
          const profile = await resolveAttorneyProfile(
            DISCOVERY_SOURCES,
            view.attorneyId,
            jurisdictionId,
          );
          return {
            jurisdictionId,
            jurisdiction,
            listed: profile.status === "ready",
            profile,
          };
        }),
      )
    : [];
  // DEV-001 pass 11 (A-PROF-2): the card as the directory shows it, from
  // the first jurisdiction where the profile is listed.
  const shown = listings.find((listing) => listing.listed) ?? null;
  const preview =
    shown !== null && shown.profile.status === "ready"
      ? {
          jurisdiction: shown.jurisdiction,
          jurisdictionId: shown.jurisdictionId,
          view: shown.profile,
          photoUrl:
            (
              await resolvePublicPhotoPaths(ATTORNEY_PHOTO_SOURCES, [
                view.attorneyId,
              ])
            ).get(view.attorneyId) ?? null,
        }
      : null;
  const [offers, schedule] = approved
    ? await Promise.all([
        resolveAttorneyOffers(OFFER_SOURCES),
        resolveAttorneySchedule(ATTORNEY_SCHEDULE_SOURCES),
      ])
    : [null, null];
  const toFinish = approved
    ? [
        {
          label: "Set your fees",
          href: "/attorney/offers",
          done:
            offers !== null &&
            offers.status === "ready" &&
            offers.current.length > 0,
          known: offers !== null && offers.status === "ready",
        },
        {
          label: "Add weekly hours",
          href: "/attorney/schedule",
          done:
            schedule !== null &&
            schedule.status === "ready" &&
            schedule.rules.length > 0,
          known: schedule !== null && schedule.status === "ready",
        },
        {
          label: "Turn on Talk Now (optional)",
          href: "/attorney/schedule",
          done:
            schedule !== null &&
            schedule.status === "ready" &&
            schedule.instant?.on === true,
          known: schedule !== null && schedule.status === "ready",
        },
      ]
    : [];
  const checked = [...view.licenses, ...view.insurance];
  const evidenceSummary =
    checked.length === 0
      ? "No claims yet"
      : `${checked.filter((c) => c.verification === "source_checked").length} of ${checked.length} claims have a recorded source check`;
  return (
    <AttorneyWorkspace
      section="profile"
      titleId="professional-setup-title"
      title={applying ? "Your application" : "Public profile"}
      description={
        applying
          ? "Your profile details and the claims Rosuno reviews, then submit"
          : "Professional setup: your profile details and the claims Rosuno reviews"
      }
      width="medium"
      pages={{
        label: "Public profile pages",
        links: PROFILE_PAGES,
        current: "/attorney/professional",
      }}
    >
      <p className="xs subtle aw-lead">
        Add and review the professional claims in your application. Claims are
        reviewed by Rosuno staff against their sources; nothing you enter is
        treated as verified because it was entered.
      </p>
      {applying ? (
        <Card id="professional-steps-title" title="Your application">
          <ol className="w-steps aw-appsteps">
            {steps.map((step) => (
              <li key={step.label} className={step.done ? "done" : undefined}>
                <a className="xs b link" href={step.href}>
                  {step.label}
                </a>
                <span className="xs muted">
                  {step.done ? "Added" : "To do"}
                </span>
              </li>
            ))}
            <li>
              <a className="xs b link" href="#professional-submit-title">
                Review &amp; submit
              </a>
              <span className="xs muted">
                {steps.every((step) => step.done)
                  ? "Ready to submit"
                  : "Submit when the steps above are done"}
              </span>
            </li>
          </ol>
        </Card>
      ) : null}
      {reviewing ? (
        <Card id="professional-status-title" title="Application submitted">
          <p className="w-note ok" role="status">
            Your application is submitted and with Rosuno review staff.
          </p>
          <ol className="w-steps aw-appsteps">
            <li className="done">
              <span className="xs b">Submitted</span>
              <span className="xs muted">
                Your claims are with review staff
              </span>
            </li>
            <li className="wait">
              <span className="xs b">Under review</span>
              <span className="xs muted">
                Review staff check your licences and claims against their
                sources, and may ask for more information
              </span>
            </li>
            <li>
              <span className="xs b">Decision</span>
              <span className="xs muted">
                You are told the outcome here and by email
              </span>
            </li>
          </ol>
          <p className="xs subtle">
            Approval alone doesn&apos;t make you visible to clients: after
            approval you set your fees and hours, and your profile is listed
            where your licence and eligibility allow.
          </p>
        </Card>
      ) : null}
      {approved ? (
        <Card
          id="professional-listing-title"
          title="Listing and what to finish"
        >
          {listings.length === 0 ? (
            <Text tone="muted">
              No licence is recorded, so the profile is not listed anywhere.
            </Text>
          ) : (
            <ul className="w-feed">
              {listings.map((listing) => (
                <li key={listing.jurisdictionId}>
                  <span
                    className={listing.listed ? "w-fd ok" : "w-fd hold"}
                    aria-hidden="true"
                  ></span>
                  <span className="col grow l-g0-minw0">
                    <span className="sm">
                      {listing.listed
                        ? `Listed in ${listing.jurisdiction}`
                        : `Not listed yet in ${listing.jurisdiction}`}
                    </span>
                    {listing.listed ? null : (
                      <span className="xs muted">
                        Listing needs fees, weekly hours or Talk Now, and a
                        current eligibility recorded by Rosuno.
                      </span>
                    )}
                  </span>
                  {listing.listed ? (
                    <a
                      className="link xs"
                      href={`/attorneys/${view.attorneyId}?jurisdiction=${listing.jurisdictionId}`}
                    >
                      View your public profile
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <p className="lbl aw-perf-ledger">To finish</p>
          <ul className="w-feed">
            {toFinish.map((item) => (
              <li key={item.label}>
                <span
                  className={item.done ? "w-fd ok" : "w-fd hold"}
                  aria-hidden="true"
                ></span>
                <span className="col grow l-g0-minw0">
                  <span className="sm">{item.label}</span>
                  <span className="xs muted">
                    {!item.known
                      ? "Could not be checked right now"
                      : item.done
                        ? "Done"
                        : "Not done yet"}
                  </span>
                </span>
                <a className="link xs" href={item.href}>
                  {item.done ? "Review" : "Open"}
                </a>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {preview === null ? null : (
        <Card id="professional-card-title" title="Your card as clients see it">
          <p className="xs subtle">
            {`As the directory shows it in ${preview.jurisdiction}, from your public profile.`}
          </p>
          <div className="aw-cardpreview">
            <AttorneyCard
              entry={{
                attorneyId: preview.view.profile.attorneyId,
                displayName: preview.view.profile.displayName,
                headline: preview.view.profile.headline,
                yearsExperience: preview.view.profile.yearsExperience,
                practiceAreas: preview.view.profile.practiceAreas,
                availableNow: preview.view.profile.availableNow,
                scheduledAvailability: preview.view.profile.windows.length > 0,
              }}
              jurisdictionName={preview.jurisdiction}
              profileHref={`/attorneys/${view.attorneyId}?jurisdiction=${preview.jurisdictionId}`}
              talkNowHref={null}
              scheduleHref={null}
              photoUrl={preview.photoUrl}
              details={{
                nextWindowStart:
                  preview.view.profile.windows[0]?.startsAt ?? null,
                offers: preview.view.offers,
              }}
            />
          </div>
        </Card>
      )}
      <Card id="professional-history-title" title="Application history">
        {history.status !== "ready" ? (
          <Text tone="muted">
            Your application history could not be shown right now.
          </Text>
        ) : history.events.length === 0 ? (
          <Text tone="muted">Nothing has been submitted yet.</Text>
        ) : (
          <>
            <ol className="aw-hist">
              {history.events.map((event, index) => (
                <li key={`${event.occurredAt}-${index}`}>
                  <span className="xs subtle">
                    <LocalTime at={event.occurredAt} />
                  </span>
                  <span className="sm">{historyText(event)}</span>
                </li>
              ))}
            </ol>
            {history.more ? (
              <p className="xs subtle">Only the newest 50 steps are shown.</p>
            ) : null}
          </>
        )}
      </Card>
      <Card
        id="professional-standing-title"
        title="Where your application stands"
      >
        <Table
          id="professional-readiness"
          caption="Where your application stands"
        >
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col">Current state</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Account access</th>
              <td>
                <Status tone="success">Active</Status>
              </td>
            </tr>
            <tr>
              <th scope="row">Application stage</th>
              <td>
                <Status tone="neutral">{STAGE_LABELS[view.stage]}</Status>
              </td>
            </tr>
            <tr>
              <th scope="row">Verification evidence</th>
              <td>
                <Status tone="neutral">{evidenceSummary}</Status>
              </td>
            </tr>
            <tr>
              <th scope="row">Current eligibility</th>
              <td>
                {view.eligibility.length === 0 ? (
                  <Status tone="warning">Not determined</Status>
                ) : (
                  <Stack gap="tight">
                    {view.eligibility.map((entry) => (
                      <Status
                        key={`${entry.jurisdiction}-${entry.context}`}
                        tone={ELIGIBILITY[entry.result].tone}
                      >
                        {`${entry.jurisdiction}, ${entry.context}: ${ELIGIBILITY[entry.result].label} on ${dateOf(entry.evaluatedAt)}`}
                      </Status>
                    ))}
                  </Stack>
                )}
              </td>
            </tr>
            <tr>
              <th scope="row">Marketplace and scheduling</th>
              <td>
                {approved ? (
                  <Status
                    tone={
                      listings.some((listing) => listing.listed)
                        ? "success"
                        : "warning"
                    }
                  >
                    {listings.some((listing) => listing.listed)
                      ? `Listed in ${listings
                          .filter((listing) => listing.listed)
                          .map((listing) => listing.jurisdiction)
                          .join(", ")}`
                      : "Not listed yet"}
                  </Status>
                ) : (
                  <Status tone="neutral">Available after approval</Status>
                )}
              </td>
            </tr>
          </tbody>
        </Table>
        <Alert tone="information" title="Each of these is a separate fact">
          An approved profile stage is not verification, a recorded source check
          is not eligibility, and eligibility does not make you bookable or
          visible to clients. Recorded eligibility is a dated staff
          determination, not a live status.
        </Alert>
        {view.informationRequests.length > 0 ? (
          <Alert
            tone="warning"
            title="Review staff asked for more information"
            role="status"
          >
            <Stack gap="tight">
              {view.informationRequests.map((request) => (
                <Text key={request.requestedAt}>
                  {`${dateOf(request.requestedAt)}: ${request.message}`}
                </Text>
              ))}
            </Stack>
          </Alert>
        ) : null}
        {view.editable ? null : (
          <Alert tone="information" title="Claims are with review staff">
            While your application is under review or after a decision, claims
            cannot be changed here. Review staff will ask if anything more is
            needed.
          </Alert>
        )}
      </Card>

      <Card id="professional-details-title" title="Profile details">
        {view.detailsEditable ? (
          <>
            {view.yearsEditable ? null : (
              <Text tone="muted">
                {`Your display name, headline, and biography can be updated. Years of experience (${view.details.yearsExperience || "not provided"}) was reviewed and stays as recorded.`}
              </Text>
            )}
            <DetailsForm
              displayName={view.details.displayName}
              headline={view.details.headline}
              bio={view.details.bio}
              yearsExperience={view.details.yearsExperience}
              yearsEditable={view.yearsEditable}
            />
          </>
        ) : (
          <Table id="profile-details" caption="Profile details">
            <tbody>
              <tr>
                <th scope="row">Display name</th>
                <td>{view.details.displayName || "Not provided"}</td>
              </tr>
              <tr>
                <th scope="row">Headline</th>
                <td>{view.details.headline || "Not provided"}</td>
              </tr>
              <tr>
                <th scope="row">Years of experience</th>
                <td>{view.details.yearsExperience || "Not provided"}</td>
              </tr>
              <tr>
                <th scope="row">Biography</th>
                <td>{view.details.bio || "Not provided"}</td>
              </tr>
            </tbody>
          </Table>
        )}
      </Card>

      <Card id="professional-photo-title" title="Profile photo">
        {photo.status !== "ready" ? (
          <Text tone="muted">
            {photo.status === "unavailable"
              ? "Your profile photo could not be read right now."
              : "Profile photos are not available for this account."}
          </Text>
        ) : (
          <>
            <div className="row l-g14-mt12-fwrwrap">
              <div className="rz-photo-preview">
                <AttorneyPortrait
                  name={view.details.displayName}
                  photoUrl={photo.photo?.path ?? null}
                />
              </div>
              <Stack gap="tight">
                {photo.photo === null ? (
                  <Text tone="muted">No profile photo yet.</Text>
                ) : (
                  <Status tone={PHOTO_STATES[photo.photo.state].tone}>
                    {PHOTO_STATES[photo.photo.state].label}
                  </Status>
                )}
                {photo.photo?.state === "published" ? (
                  <Text size="small" tone="muted">
                    Shown on your public profile and directory card wherever
                    your profile is listed.
                  </Text>
                ) : photo.photo?.state === "pending_review" ? (
                  <Text size="small" tone="muted">
                    Only you and Rosuno review staff can see it until it is
                    approved.
                  </Text>
                ) : photo.photo?.state === "rejected" ? (
                  <Text size="small" tone="muted">
                    It is not shown to anyone else. You can upload another
                    photo.
                  </Text>
                ) : null}
              </Stack>
            </div>
            {photo.configuration.outcome !== "selected" ? (
              <Text tone="muted">
                Profile photos are not available on Rosuno yet. Your profile
                shows your initials.
              </Text>
            ) : (
              <>
                {photo.configuration.reviewRequired ? (
                  <Text size="small" tone="muted">
                    Rosuno review staff check each photo before it is shown to
                    anyone else.
                  </Text>
                ) : null}
                <PhotoUploadForm
                  acknowledgment={photo.configuration.acknowledgmentText}
                  replacing={photo.photo !== null}
                />
              </>
            )}
            {photo.photo === null ? null : <PhotoRemoveForm />}
          </>
        )}
      </Card>

      <Card id="professional-licenses-title" title="License claims">
        {view.licenses.length === 0 ? (
          <Text tone="muted">No license claims yet.</Text>
        ) : (
          <Table id="license-claims" caption="License claims">
            <thead>
              <tr>
                <th scope="col">Jurisdiction</th>
                <th scope="col">Number</th>
                <th scope="col">Verification</th>
                <th scope="col">Status reported by source</th>
              </tr>
            </thead>
            <tbody>
              {view.licenses.map((license) => (
                <tr key={license.id}>
                  <td>
                    {license.jurisdiction}
                    {license.waitlist ? (
                      <>
                        {" "}
                        <Status tone="neutral">Waitlist</Status>
                      </>
                    ) : null}
                  </td>
                  <td>{license.licenseNumber}</td>
                  <td>
                    <Status tone={VERIFICATION[license.verification].tone}>
                      {VERIFICATION[license.verification].label}
                    </Status>
                  </td>
                  <td>{license.observedStatus ?? "Not yet checked"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {view.licenses.some((license) => license.waitlist) ? (
          <Text size="small" tone="muted">
            Waitlist: this jurisdiction is not open yet. A licence there gives
            no marketplace visibility, referrals or consultations until it
            opens.
          </Text>
        ) : null}
        {view.licenses
          .filter((license) => license.editable)
          .map((license) => (
            <Disclosure
              key={license.id}
              summary={`Edit license ${license.licenseNumber}`}
            >
              <LicenseForm
                jurisdictions={view.jurisdictions}
                license={license}
              />
            </Disclosure>
          ))}
        {view.editable ? (
          view.jurisdictions.length === 0 ? (
            <Alert tone="warning" title="No jurisdictions are configured">
              License claims can be added once Rosuno configures licensing
              jurisdictions.
            </Alert>
          ) : (
            <StickyDisclosure
              summary="Add a license claim"
              open={view.licenses.length === 0}
            >
              <LicenseForm jurisdictions={view.jurisdictions} />
            </StickyDisclosure>
          )
        ) : null}
      </Card>

      <Card id="professional-insurance-title" title="Insurance claims">
        {view.insurance.length === 0 ? (
          <Text tone="muted">No insurance claims yet.</Text>
        ) : (
          <Table id="insurance-claims" caption="Insurance claims">
            <thead>
              <tr>
                <th scope="col">Jurisdiction</th>
                <th scope="col">Insurer</th>
                <th scope="col">Coverage</th>
                <th scope="col">Verification</th>
              </tr>
            </thead>
            <tbody>
              {view.insurance.map((record) => (
                <tr key={record.id}>
                  <td>{record.jurisdiction}</td>
                  <td>{record.carrierName}</td>
                  <td>
                    {record.coverageFrom || record.coverageUntil
                      ? `${record.coverageFrom || "?"} to ${record.coverageUntil || "?"}`
                      : "Dates not stated"}
                  </td>
                  <td>
                    <Status tone={VERIFICATION[record.verification].tone}>
                      {VERIFICATION[record.verification].label}
                    </Status>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {view.insurance
          .filter((record) => record.editable)
          .map((record) => (
            <Disclosure
              key={record.id}
              summary={`Edit insurance with ${record.carrierName}`}
            >
              <InsuranceForm
                jurisdictions={view.jurisdictions}
                record={record}
              />
            </Disclosure>
          ))}
        {view.editable && view.jurisdictions.length > 0 ? (
          <StickyDisclosure summary="Add an insurance claim">
            <InsuranceForm jurisdictions={view.jurisdictions} />
          </StickyDisclosure>
        ) : null}
      </Card>

      <Card
        id="professional-areas-title"
        title="Practice areas"
        link={{ href: "/attorney/practice-areas", label: "Manage" }}
      >
        <Text tone="muted">
          Rosuno approval lets you offer a practice area on Rosuno in one
          jurisdiction. It is not a licence and not a specialist certification.
        </Text>
        {areas.status !== "ready" ? (
          <Text tone="muted">Practice areas could not be read right now.</Text>
        ) : areas.memberships.length === 0 && applicationDrafts.length === 0 ? (
          <Text tone="muted">No practice areas requested yet.</Text>
        ) : (
          <Text tone="muted">
            {[
              ...Object.entries(
                areas.memberships.reduce<Record<string, number>>(
                  (counts, m) => ({
                    ...counts,
                    [m.status]: (counts[m.status] ?? 0) + 1,
                  }),
                  {},
                ),
              ).map(
                ([status, n]) =>
                  `${n} ${AREA_SUMMARY[status] ?? AREA_SUMMARY.other}`,
              ),
              ...(applicationDrafts.length === 0
                ? []
                : [
                    `${applicationDrafts.length} draft (sent with the application)`,
                  ]),
            ].join(" · ")}
          </Text>
        )}
        <Cluster>
          <ButtonLink variant="secondary" href="/attorney/practice-areas">
            Open Practice Areas &amp; Specializations
          </ButtonLink>
        </Cluster>
      </Card>

      {view.editable ? (
        <Card
          id="professional-submit-title"
          title={
            view.informationRequests.length > 0
              ? "More information requested"
              : "Submit for review"
          }
        >
          {view.canSubmit ? (
            <>
              <Text tone="muted">
                Submitting moves your application to review. Claims cannot be
                changed while it is under review. Submitting approves nothing.
              </Text>
              {view.hasLicenseClaim ? null : (
                <Alert tone="warning" title="No license claim yet">
                  Review staff verify licenses against their sources. Without a
                  license claim they will likely return your application for
                  more information.
                </Alert>
              )}
              {areasReady.status === "incomplete" ? (
                <Alert tone="warning" title="Practice areas to complete">
                  Complete these practice-area requests before submitting:{" "}
                  {areasReady.drafts
                    .map((d) => `${d.practiceArea} (${d.jurisdiction})`)
                    .join(", ")}
                  .
                </Alert>
              ) : areasReady.status === "ready" ||
                areasReady.status === "unavailable" ? (
                // When the practice areas cannot be read here, submission
                // stays possible: the database checks every draft again.
                <SubmitApplicationForm
                  returned={view.informationRequests.length > 0}
                />
              ) : (
                <Alert tone="information" title="Request a practice area first">
                  Your application needs at least one practice-area request.{" "}
                  <a className="link" href="/attorney/practice-areas">
                    Request a practice area
                  </a>
                  .
                </Alert>
              )}
            </>
          ) : null}
        </Card>
      ) : null}
      <Cluster>
        <ButtonLink variant="tertiary" href="/attorney/dashboard">
          Back to Overview
        </ButtonLink>
      </Cluster>
    </AttorneyWorkspace>
  );
}
