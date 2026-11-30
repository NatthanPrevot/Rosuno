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

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  resolvePracticeAreaOverview,
  type Membership,
  type RequestSummary,
} from "../../../src/application/practice-areas.ts";
import { PRACTICE_AREA_SOURCES } from "../../../src/infrastructure/professional/practice-area-adapter.ts";
import {
  AttorneyGate,
  AttorneyWorkspace,
  Card,
  Pill,
  PROFILE_PAGES,
} from "../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  ButtonLink,
  Cluster,
  Table,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import {
  APPROVAL_NOTE,
  MEMBERSHIP_LABELS,
  REQUEST_KIND_LABELS,
  REQUEST_STATE_LABELS,
} from "../../../src/presentation/practice-area-labels.ts";
import { reasonLabel } from "../../../src/presentation/professional-labels.ts";
import { StickyDisclosure } from "../../../src/presentation/sticky-disclosure.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import {
  RequestSpecializationForm,
  SpecializationToggle,
  StartRequestForm,
} from "./forms.tsx";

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

function RequestRows({
  rows,
  applicant,
}: {
  readonly rows: readonly RequestSummary[];
  readonly applicant: boolean;
}) {
  return (
    <Table id="practice-area-request-list" caption="Requests">
      <thead>
        <tr>
          <th scope="col">Jurisdiction</th>
          <th scope="col">Practice area</th>
          <th scope="col">Request</th>
          <th scope="col">Status</th>
          <th scope="col">Open</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <td>{row.jurisdiction}</td>
            <td>{row.practiceArea}</td>
            <td>{REQUEST_KIND_LABELS[row.kind]}</td>
            <td>
              <Pill tone={REQUEST_STATE_LABELS[row.state].tone}>
                {REQUEST_STATE_LABELS[row.state].label}
              </Pill>
              {row.state === "draft" &&
              row.origin === "application" &&
              applicant ? (
                <span className="xs subtle"> Sent with your application</span>
              ) : null}
            </td>
            <td>
              <a
                className="link sm"
                href={`/attorney/practice-areas/requests/${row.id}`}
              >
                {row.state === "information_requested"
                  ? "Update and resubmit"
                  : "Open"}
              </a>
            </td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function ApprovedArea({
  membership,
  subcategories,
}: {
  readonly membership: Membership;
  readonly subcategories: readonly {
    readonly id: string;
    readonly practiceAreaId: string;
    readonly code: string;
    readonly name: string;
    readonly active: boolean;
    readonly approvalRequired: boolean;
    readonly updatedAt: string;
  }[];
}) {
  const own = subcategories.filter(
    (s) => s.practiceAreaId === membership.practiceAreaId,
  );
  return (
    <div className="w-box aw-box">
      <Cluster>
        <b>{membership.practiceArea}</b>
        <span className="sm subtle">{membership.jurisdiction}</span>
        <Pill tone={membership.listed ? "success" : "neutral"}>
          {membership.listed ? "Shown in search" : "Not shown in search"}
        </Pill>
      </Cluster>
      <Text tone="muted">
        {membership.effectiveFrom === null ? null : (
          <>
            Approved from{" "}
            <LocalTime at={membership.effectiveFrom} style="date" />
          </>
        )}
        {membership.effectiveUntil === null ? null : (
          <>
            {" "}
            until <LocalTime at={membership.effectiveUntil} style="date" />
          </>
        )}
      </Text>
      {membership.listed || membership.reasons.length === 0 ? null : (
        <ul className="sm subtle">
          {membership.reasons.map((reason) => (
            <li key={reason}>{reasonLabel(reason)}</li>
          ))}
        </ul>
      )}
      <Text tone="muted">
        {membership.heldSubcategories.length === 0
          ? "No specializations shown yet."
          : `Specializations shown: ${membership.heldSubcategories.join(", ")}`}
      </Text>
      {own.length === 0 ? null : (
        <StickyDisclosure summary="Manage specializations">
          {own.map((sub) =>
            sub.approvalRequired ? (
              <div className="row" key={sub.id}>
                <span className="sm">
                  {sub.name}{" "}
                  <span className="xs subtle">
                    {membership.heldSubcategories.includes(sub.name)
                      ? "Approved"
                      : "Needs review"}
                  </span>
                </span>
                {membership.heldSubcategories.includes(sub.name) ? (
                  <SpecializationToggle
                    membership={membership.id}
                    subcategory={sub}
                    selected
                  />
                ) : (
                  <RequestSpecializationForm
                    jurisdictionId={membership.jurisdictionId}
                    practiceAreaId={membership.practiceAreaId}
                    subcategory={sub}
                  />
                )}
              </div>
            ) : (
              <SpecializationToggle
                key={sub.id}
                membership={membership.id}
                subcategory={sub}
                selected={membership.heldSubcategories.includes(sub.name)}
              />
            ),
          )}
        </StickyDisclosure>
      )}
    </div>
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
  const approved = view.memberships.filter((m) => m.status === "authorised");
  const notApproved = view.memberships.filter(
    (m) =>
      m.status === "refused" ||
      m.status === "withdrawn" ||
      m.status === "suspended" ||
      m.status === "revoked",
  );
  const pending = view.requests.filter(
    (r) =>
      r.state === "submitted" ||
      r.state === "under_review" ||
      r.state === "information_requested",
  );
  const drafts = view.requests.filter((r) => r.state === "draft");
  const closed = view.requests.filter(
    (r) => r.state === "denied" || r.state === "withdrawn",
  );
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
          <a className="link" href="/attorney/professional?step=practice-areas">
            Back to your application
          </a>
        </p>
      ) : null}
      <p className="xs subtle aw-lead">{APPROVAL_NOTE}</p>
      <Card id="practice-areas-approved-title" title="Approved">
        {approved.length === 0 ? (
          <Text tone="muted">No approved practice areas yet.</Text>
        ) : (
          approved.map((m) => (
            <ApprovedArea
              key={m.id}
              membership={m}
              subcategories={view.subcategories}
            />
          ))
        )}
      </Card>
      <Card id="practice-areas-pending-title" title="Pending">
        {pending.length === 0 ? (
          <Text tone="muted">No requests waiting for review.</Text>
        ) : (
          <RequestRows rows={pending} applicant={applicant} />
        )}
      </Card>
      <Card id="practice-areas-drafts-title" title="Drafts">
        {drafts.length === 0 ? (
          <Text tone="muted">No drafts.</Text>
        ) : (
          <>
            {applicant ? (
              <Text tone="muted">
                Drafts are sent with your application when you submit it.
              </Text>
            ) : null}
            <RequestRows rows={drafts} applicant={applicant} />
          </>
        )}
      </Card>
      <Card id="practice-areas-closed-title" title="Not approved">
        {notApproved.length === 0 && closed.length === 0 ? (
          <Text tone="muted">Nothing here.</Text>
        ) : (
          <>
            {notApproved.length === 0 ? null : (
              <Table id="practice-area-not-approved" caption="Practice areas">
                <thead>
                  <tr>
                    <th scope="col">Jurisdiction</th>
                    <th scope="col">Practice area</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {notApproved.map((m) => (
                    <tr key={m.id}>
                      <td>{m.jurisdiction}</td>
                      <td>{m.practiceArea}</td>
                      <td>
                        <Pill tone={MEMBERSHIP_LABELS[m.status].tone}>
                          {MEMBERSHIP_LABELS[m.status].label}
                        </Pill>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            {closed.length === 0 ? null : (
              <RequestRows rows={closed} applicant={applicant} />
            )}
          </>
        )}
      </Card>
      <Card
        id="practice-areas-jurisdictions-title"
        title="Jurisdiction restrictions"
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
                  ? "; on the waitlist (not open on Rosuno yet, so requests there wait)"
                  : ""}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card id="practice-areas-request-title" title="Request a practice area">
        {!view.canRequest ? (
          <Text tone="muted">
            New requests can be made again once your application review is
            complete.
          </Text>
        ) : view.jurisdictions.length === 0 ||
          view.practiceAreas.length === 0 ? (
          <Alert tone="information" title="Not available yet" role="status">
            Requests can be made once you have a licence claim on file and
            Rosuno has configured practice areas.
          </Alert>
        ) : (
          <StartRequestForm
            jurisdictions={view.jurisdictions.map((j) => ({
              value: j.id,
              label: j.name,
            }))}
            practiceAreas={view.practiceAreas}
            blocked={view.startBlocked}
          />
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
