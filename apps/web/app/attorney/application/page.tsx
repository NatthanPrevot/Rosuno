// The attorney application status (DEV-001).
//
// Rendered on the server for every request and never indexed. The attorney
// step-up gate runs first, as on every attorney page. Then the centralized
// account standing (src/application/workspace-routing.ts) reads, through the
// request's own session, the account's own Attorney Profile lifecycle stage
// and, in the applicant stage, the staff requests for more information (the
// existing P3-003 exact-key read), and the page shows the one fixed state
// that results, in the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8,
// Apply.dc.html, application status) inside the attorney workspace frame:
// the application in progress, more information needed (each request as
// written for the applicant), under review, or approved; a suspended or
// removed profile sees the frame's own panel without workspace navigation.
// The page only reads: it changes nothing, reads no route parameter, query,
// header or cookie of its own, and each linked page decides its own access.
// Every stage is a record stage only: approval of the application is not
// verification, eligibility or bookability, which are tracked separately.

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  ATTORNEY_STANDING_LABELS,
  resolveAccountStanding,
  signInPathTo,
  type AttorneyStanding,
} from "../../../src/application/workspace-routing.ts";
import { ACCOUNT_STANDING_WITH_REQUESTS } from "../../../src/infrastructure/identity/account-standing-source.ts";
import {
  ApplicationTimeline,
  InformationRequests,
  type TimelineStep,
} from "../../../src/presentation/attorney-application.tsx";
import {
  AttorneyGate,
  AttorneyWorkspace,
  Card,
  Pill,
  whenText,
} from "../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  ButtonLink,
  Cluster,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { requireSteppedUp } from "../../account/gate.ts";

export const metadata: Metadata = {
  title: "Attorney application status",
  robots: { index: false, follow: false },
};

type Stage = "in-progress" | "more-information" | "under-review" | "approved";

// The design's six steps for each stage the workspace admits: the
// application, its review and outcome, then verification, setup and
// readiness, which approval never completes on its own.
function stepsOf(stage: Stage): readonly TimelineStep[] {
  const prepared = stage === "under-review" || stage === "approved";
  return [
    {
      title: "Application started",
      detail: "Your attorney profile is on record",
      state: "done",
    },
    stage === "more-information"
      ? {
          title: "Information required",
          detail: "Waiting on you",
          state: "warn",
        }
      : {
          title: "Professional details",
          detail: prepared ? "Submitted for review" : "Add and submit",
          state: prepared ? "done" : "cur",
        },
    {
      title: "Under review",
      detail: "Rosuno reviews your application",
      state:
        stage === "under-review"
          ? "cur"
          : stage === "approved"
            ? "done"
            : "next",
    },
    {
      title: "Outcome",
      detail: stage === "approved" ? "Approved" : "After review",
      state: stage === "approved" ? "done" : "next",
    },
    {
      title: "Verification",
      detail: "Identity, license, standing",
      state: "next",
    },
    {
      title: "Setup and readiness",
      detail: "Nothing goes live automatically",
      state: "next",
    },
  ];
}

const STAGE_TONES = {
  "in-progress": "information",
  "more-information": "warning",
  "under-review": "information",
  approved: "success",
} as const;

const SEPARATE_TRACKS =
  "Application, verification, eligibility, setup and Talk Now readiness are tracked separately — approval of the application alone doesn’t make you visible to clients. Timelines aren’t promised.";

function Gate({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <AttorneyGate titleId="attorney-application-status-title" title={title}>
      {children}
    </AttorneyGate>
  );
}

function ReturnHome() {
  return (
    <ButtonLink variant="tertiary" href="/">
      Return to the home page
    </ButtonLink>
  );
}

function StatusPage({
  stage,
  requests,
}: {
  readonly stage: Stage;
  readonly requests: readonly {
    readonly requestedAt: string;
    readonly message: string;
  }[];
}) {
  return (
    <AttorneyWorkspace
      section={null}
      titleId="attorney-application-status-title"
      title={ATTORNEY_STANDING_LABELS[stage]}
      description="Your attorney application with Rosuno"
      width="medium"
    >
      <ApplicationTimeline steps={stepsOf(stage)} />
      {stage === "more-information" ? (
        <InformationRequests requests={requests} when={whenText}>
          <Cluster>
            <ButtonLink variant="primary" href="/attorney/professional">
              Update your application
            </ButtonLink>
          </Cluster>
        </InformationRequests>
      ) : null}
      <Card id="attorney-application-status-card" title="Where things stand">
        <Text tone="muted">
          <Pill tone={STAGE_TONES[stage]}>
            {ATTORNEY_STANDING_LABELS[stage]}
          </Pill>
        </Text>
        {stage === "in-progress" ? (
          <>
            <Text tone="muted">
              Add your professional details, licences and insurance, then submit
              your application for review. Nothing is sent to Rosuno until you
              submit it.
            </Text>
            <Cluster>
              <ButtonLink variant="primary" href="/attorney/professional">
                Continue your application
              </ButtonLink>
            </Cluster>
          </>
        ) : null}
        {stage === "more-information" ? (
          <Text tone="muted">
            Your application is back with you. Update what review staff asked
            for in your professional details, then submit it again.
          </Text>
        ) : null}
        {stage === "under-review" ? (
          <>
            <Text tone="muted">
              Your application has been submitted and Rosuno&apos;s review staff
              are reviewing it. Your details can&apos;t be changed while it is
              under review. If more information is needed, it will be shown here
              and in your professional details.
            </Text>
            <Text tone="muted">
              Review timing isn&apos;t promised.{" "}
              <span className="ph">[per review policy]</span>
            </Text>
            <Cluster>
              <ButtonLink variant="secondary" href="/attorney/professional">
                View what you submitted
              </ButtonLink>
            </Cluster>
          </>
        ) : null}
        {stage === "approved" ? (
          <>
            <Text tone="muted">
              Your application is approved. Next, complete your professional
              setup. You&apos;ll appear to clients only once you&apos;re
              verified, eligible and set up.
            </Text>
            <Cluster>
              <ButtonLink variant="primary" href="/attorney/dashboard">
                Open attorney workspace
              </ButtonLink>
              <ButtonLink variant="secondary" href="/attorney/professional">
                Professional setup
              </ButtonLink>
            </Cluster>
          </>
        ) : null}
        <p className="xs subtle">{SEPARATE_TRACKS}</p>
      </Card>
    </AttorneyWorkspace>
  );
}

const ADMITTED: readonly AttorneyStanding[] = Object.freeze([
  "in-progress",
  "more-information",
  "under-review",
  "approved",
]);

function isAdmitted(standing: AttorneyStanding): standing is Stage {
  return ADMITTED.includes(standing);
}

export default async function AttorneyApplicationStatusPage() {
  // The standing belongs to each request on the server; never prerender or
  // cache it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/application");
  const standing = await resolveAccountStanding(ACCOUNT_STANDING_WITH_REQUESTS);
  if (standing.status === "sign-in-required") {
    return (
      <Gate title="Sign in to continue">
        <Text tone="muted">
          Your attorney application is available only to its signed-in account.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href={signInPathTo("/attorney/application")}
          >
            Sign in
          </ButtonLink>
          <ReturnHome />
        </Cluster>
      </Gate>
    );
  }
  if (standing.status !== "ready" || standing.accountState !== "active") {
    return (
      <Gate title="Application status unavailable">
        <Alert tone="error" title="The status could not be shown" role="alert">
          Your application status could not be shown right now. Please try again
          later.
        </Alert>
        <Cluster>
          <ReturnHome />
        </Cluster>
      </Gate>
    );
  }
  if (standing.attorney === null) {
    return (
      <Gate title="No attorney application yet">
        <Text tone="muted">
          This account has not started an attorney application. You can start
          one with this account; starting it grants nothing by itself.
        </Text>
        <Cluster>
          <ButtonLink variant="primary" href="/attorney/apply">
            Start an attorney application
          </ButtonLink>
          {standing.client ? (
            <ButtonLink variant="secondary" href="/client">
              Client workspace
            </ButtonLink>
          ) : null}
        </Cluster>
      </Gate>
    );
  }
  if (isAdmitted(standing.attorney)) {
    return (
      <StatusPage
        stage={standing.attorney}
        requests={standing.informationRequests}
      />
    );
  }
  return (
    <Gate title={ATTORNEY_STANDING_LABELS[standing.attorney]}>
      <Alert
        tone="warning"
        title={
          standing.attorney === "suspended"
            ? "Your attorney profile is suspended"
            : "Your attorney profile has been removed"
        }
        role="status"
      >
        {standing.attorney === "suspended"
          ? "While it is suspended you can't use the attorney workspace or take requests. "
          : "The attorney workspace is no longer available to this account. "}
        Any other access the account has is unchanged.{" "}
        <span className="ph">
          [reasons and any reconsideration — per review policy]
        </span>
      </Alert>
      <Cluster>
        <ButtonLink variant="secondary" href="/help">
          Help
        </ButtonLink>
        {standing.client ? (
          <ButtonLink variant="secondary" href="/client">
            Client workspace
          </ButtonLink>
        ) : null}
        <ReturnHome />
      </Cluster>
    </Gate>
  );
}
