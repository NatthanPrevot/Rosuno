// Practice Areas & Specializations (DEV-001 pass 5; the owner's requirement
// keeping licensure, Rosuno-approved practice areas, subcategories and
// certifications apart).
//
// Rendered on the server for every request and never indexed, behind the
// step-up gate. The attorney's own memberships (Rosuno's approval of a
// practice area in one jurisdiction), requests and specializations are read
// from the database through the request's own session; every state shown is
// the database's, and every change is a request the review staff decide.
// Rosuno approval is not a licence and not a specialist certification.
// DEV-001 release 4: before approval the frame shows the applicant's own
// navigation (no workspace sections or Talk Now) and a link back to the
// application's practice areas step.
// DEV-001 release 4 (UX plan WP2): the catalog picker (one tab per licensed
// jurisdiction, a searchable list of the configured practice areas the
// database would accept, each chosen area opening its specializations and a
// statement) requests several areas at once, each its own request; and the
// attorney's practice areas are one card per area and jurisdiction with its
// pill and next action (the details a draft needs filled in on the card),
// instead of tables split by state, in plain words.
// DEV-001 release 5, pass 16b: after approval the picker offers only the
// licensed jurisdictions Rosuno is open in (a waitlisted or paused one is
// named with why), as the Public profile's Practice areas card does, and
// each page links to the other.

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { resolvePracticeAreaOverview } from "../../../src/application/practice-areas.ts";
import { isPreProductionEnvironment } from "../../../src/infrastructure/environment/environment-configuration.ts";
import { PRACTICE_AREA_SOURCES } from "../../../src/infrastructure/professional/practice-area-adapter.ts";
import {
  AttorneyGate,
  AttorneyWorkspace,
  Card,
  PROFILE_PAGES,
} from "../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  AppLink,
  ButtonLink,
  Cluster,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { APPROVAL_NOTE } from "../../../src/presentation/practice-area-labels.ts";
import { requireSteppedUp } from "../../account/gate.ts";
import { PracticeAreaCards } from "./cards.tsx";
import { CatalogPicker } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Practice areas",
  robots: { index: false, follow: false },
};

function GateFrame({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <AttorneyGate titleId="practice-areas-title" title={title}>
      {children}
    </AttorneyGate>
  );
}

export default async function PracticeAreasPage() {
  // The page belongs to each request on the server; never prerender it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/practice-areas");
  const view = await resolvePracticeAreaOverview(PRACTICE_AREA_SOURCES);
  if (view.status === "sign-in-required") {
    return (
      <GateFrame title="Sign in to continue">
        <Text tone="muted">
          Practice areas are available only to a signed-in account with an
          attorney profile.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href="/sign-in?continuation=%2Fattorney%2Fpractice-areas"
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <GateFrame title="Practice areas not available">
        <Alert tone="warning" title="Not available" role="status">
          Practice areas are not available for this account.
        </Alert>
      </GateFrame>
    );
  }
  if (view.status === "unavailable") {
    return (
      <GateFrame title="Practice areas unavailable">
        <Alert tone="error" title="Could not be opened" role="alert">
          Practice areas could not be opened right now. Please try again later.
        </Alert>
      </GateFrame>
    );
  }
  const applicant = view.stage === "applicant";
  // DEV-001 release 4: before approval, the applicant's own navigation and
  // the way back to the application's practice areas step.
  const applying = view.stage !== "approved";
  return (
    <AttorneyWorkspace
      section="profile"
      titleId="practice-areas-title"
      title="Practice Areas & Specializations"
      description="Your Rosuno-approved practice areas, specializations and requests"
      width="medium"
      pages={
        applying
          ? undefined
          : {
              label: "Public profile pages",
              links: PROFILE_PAGES,
              current: "/attorney/practice-areas",
            }
      }
      applicant={applying ? "/attorney/practice-areas" : null}
    >
      {applying ? (
        <p className="sm">
          <AppLink
            className="link"
            href="/attorney/professional?section=practice-areas"
          >
            Back to your application
          </AppLink>
        </p>
      ) : null}
      <p className="xs subtle aw-lead">{APPROVAL_NOTE}</p>
      <Card id="practice-areas-request-title" title="Request practice areas">
        {!view.canRequest ? (
          <Text tone="muted">
            New requests can be made again once your application review is
            complete.
          </Text>
        ) : view.jurisdictions.length === 0 ? (
          // DEV-001 pass 15c: a licence comes first, said plainly, with the
          // way to add one (the application's licences step before approval).
          <Alert tone="information" title="Add a licence first" role="status">
            You choose practice areas in each jurisdiction where you hold a
            licence, so add your licence first.{" "}
            {applying ? (
              <AppLink
                className="link"
                href="/attorney/professional?section=credentials"
              >
                Add a licence
              </AppLink>
            ) : (
              <AppLink className="link" href="/attorney/compliance">
                See your licences
              </AppLink>
            )}
          </Alert>
        ) : view.practiceAreas.length === 0 ? (
          <Alert tone="information" title="Not available yet" role="status">
            Rosuno hasn&apos;t configured practice areas yet. Please come back
            later.
          </Alert>
        ) : applying ? (
          <CatalogPicker
            jurisdictions={view.jurisdictions.map((j) => ({
              value: j.id,
              label: j.name,
            }))}
            practiceAreas={view.practiceAreas}
            subcategories={view.subcategories}
            blocked={view.startBlocked}
            applicant={applicant}
            waitlisted={view.jurisdictions
              .filter((j) => j.waitlist)
              .map((j) => j.id)}
          />
        ) : view.jurisdictions.every((j) => j.waitlist || j.paused === true) ? (
          <Text tone="muted">
            Rosuno isn&apos;t taking new practice-area requests in the states
            where you&apos;re licensed right now; see below for each state.
          </Text>
        ) : (
          <CatalogPicker
            jurisdictions={view.jurisdictions
              .filter((j) => !j.waitlist && j.paused !== true)
              .map((j) => ({ value: j.id, label: j.name }))}
            practiceAreas={view.practiceAreas}
            subcategories={view.subcategories}
            blocked={view.startBlocked}
            applicant={false}
            closed={view.jurisdictions
              .filter((j) => j.waitlist || j.paused === true)
              .map((j) => ({
                name: j.name,
                reason: j.waitlist
                  ? ("waitlist" as const)
                  : ("paused" as const),
              }))}
          />
        )}
      </Card>
      <Card id="practice-areas-mine-title" title="Your practice areas">
        <PracticeAreaCards
          view={view}
          applicant={applicant}
          testEnvironment={isPreProductionEnvironment()}
        />
      </Card>
      <Card
        id="practice-areas-jurisdictions-title"
        title="Where you can request"
      >
        {view.jurisdictions.length === 0 ? (
          <Text tone="muted">
            Add a licence claim in your profile first: practice areas are
            requested only in a jurisdiction where you hold a licence on file.
          </Text>
        ) : (
          <ul className="sm">
            {view.jurisdictions.map((j) => (
              <li key={j.id}>
                {j.name}: licence on file
                {j.waitlist
                  ? "; Rosuno isn’t open to clients there yet, so approved areas show once it opens"
                  : j.paused === true
                    ? "; Rosuno has paused requests there for now, and approved areas there are kept as they are"
                    : ""}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Cluster>
        <ButtonLink variant="tertiary" href="/attorney/professional">
          Back to your profile
        </ButtonLink>
      </Cluster>
    </AttorneyWorkspace>
  );
}
