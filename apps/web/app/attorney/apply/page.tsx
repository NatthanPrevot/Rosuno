// Attorney application entry (P3-002).
//
// Rendered on the server for every request: the trusted server session, a
// fresh read of the request's own Auth user, and that account's own records,
// read without any privileged credential, decide which fixed state the page
// shows. The page only reads; the one form posts an explicit start request
// to the server action, which decides afresh on the server. The page reads no
// route parameter, query, header, cookie, or form field of its own. A
// visitor who is not signed in sees informational content, the existing
// sign-in and a link to the attorney registration entry (DEV-001): no
// account is created here. The start form is offered only
// when the privileged start boundary is configured, checked without building
// it (P3-003), so a start that would certainly fail is never offered. Every refusal reason shows the
// same fixed message, and no state shows an identifier or record. Starting an
// application records an applicant stage only; this page establishes no
// professional verification, approval, or eligibility.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8,
// Apply.dc.html): the application page on the design's paper background,
// with the breadcrumb back to For attorneys and the page title. DEV-001
// registration and routing: a visitor who is not signed in is offered the
// attorney registration entry (/sign-up?path=attorney) and sign-in that
// returns here. Starting runs at the account's current sign-in (the start
// action stays outside the step-up gate, as before); attorney pages then ask
// for the authenticator code (the MVP-001 S2 step-up for every attorney
// principal, an applicant included, which is unchanged).
//
// DEV-001 pass 7 (PASS6-SPEC §4 row 31; Apply.dc.html inside the public
// site): a visitor who is not signed in sees the page inside the public site
// chrome (the visitor header and the footer, as the sign-in and sign-up
// pages do); every signed-in state keeps the attorney area's own account
// strip only, so no page shows two headers.
//
// DEV-001 release 4 (guided application): the start is the application's
// first step, "Welcome", in the design's step list (welcome, secure your
// account, licences, practice areas, insurance, about you, review and
// submit): what the application asks for, how review works, and the one
// start form. An application on record continues in the application itself
// (/attorney/professional), which opens its next step; the account's
// sign-in security comes first through the attorney step-up gate, which
// shows it as the "Secure your account" step.
//
// DEV-001 release 5, pass 16b (the owner's directive of 2026-11-30): the
// start is the opening of the five-section application (Personal
// information, Licences & credentials, Practice areas & specializations,
// Verification & documents, Review & submit), with authenticator setup as
// the gate right after starting; one explicit start form (a POST: nothing is
// started by opening a page). An application on record continues where its
// standing lands (the centralized routing's own destinations: the
// application while it is prepared, the applicant workspace once it is
// sent, the attorney workspace once approved).

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import {
  ATTORNEY_APPLICATION_INTENT,
  resolveAttorneyApplicationEntry,
} from "../../../src/application/attorney-application.ts";
import {
  ATTORNEY_DESTINATIONS,
  resolveAccountStanding,
} from "../../../src/application/workspace-routing.ts";
import { ACCOUNT_STANDING_SOURCES } from "../../../src/infrastructure/identity/account-standing-source.ts";
import {
  ATTORNEY_APPLICANT_START_CONFIGURED,
  ATTORNEY_APPLICATION_ACCOUNT,
  ATTORNEY_APPLICATION_RECORDS,
} from "../../../src/infrastructure/identity/attorney-application-provisioning.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../src/infrastructure/identity/server-session-source.ts";
import {
  APPLICATION_SECTION_LABELS,
  ApplicantFrame,
  railBefore,
} from "../../../src/presentation/applicant-frame.tsx";
import {
  Alert,
  Button,
  ButtonLink,
  Cluster,
  Disclosure,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { SitePage } from "../../../src/presentation/site-chrome.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { startApplication } from "./actions.ts";

export const metadata: Metadata = {
  title: "Attorney application",
  robots: { index: false, follow: false },
};

const TITLE_ID = "attorney-application-title";

// DEV-001 pass 16b: the rail before anything is started: the gate comes
// right after starting, and no section can be opened yet.
const START_RAIL = railBefore("todo");

// What the application asks for, section by section, in plain words.
function WhatYouNeed() {
  return (
    <ul className="rz-ap-needs">
      <li>
        <span className="rz-ap-needs__t">{`1 · ${APPLICATION_SECTION_LABELS.personal}`}</span>
        <span className="sm muted">
          Your name as clients will see it, from your account, and your years in
          practice.
        </span>
      </li>
      <li>
        <span className="rz-ap-needs__t">{`2 · ${APPLICATION_SECTION_LABELS.credentials}`}</span>
        <span className="sm muted">
          Each bar admission you hold, and your professional liability
          insurance, added once for every state it covers.
        </span>
      </li>
      <li>
        <span className="rz-ap-needs__t">{`3 · ${APPLICATION_SECTION_LABELS["practice-areas"]}`}</span>
        <span className="sm muted">
          The areas of law you&apos;ll offer, in each state where you&apos;re
          licensed.
        </span>
      </li>
      <li>
        <span className="rz-ap-needs__t">{`4 · ${APPLICATION_SECTION_LABELS.verification}`}</span>
        <span className="sm muted">
          Only what Rosuno asks for the practice areas you choose, if anything.
        </span>
      </li>
      <li>
        <span className="rz-ap-needs__t">{`5 · ${APPLICATION_SECTION_LABELS.review}`}</span>
        <span className="sm muted">
          Check everything in one place, then send it to Rosuno.
        </span>
      </li>
      <li>
        <span className="rz-ap-needs__t">Your phone</span>
        <span className="sm muted">
          With an authenticator app, to secure your account before the first
          section. We&apos;ll show you how.
        </span>
      </li>
    </ul>
  );
}

// How review works, in fixed words; timing is the review policy's.
function HowReviewWorks() {
  return (
    <Disclosure summary="How review works">
      <Text tone="muted">
        You can stop at any point: what you add is kept, and nothing is sent to
        Rosuno until you submit. Rosuno then reviews your application and checks
        your licences and insurance against their sources. If anything more is
        needed, you&apos;ll see the request here and by email.
      </Text>
      <Text tone="muted">
        Starting or submitting an application doesn&apos;t verify or approve
        you, and approval alone doesn&apos;t make you visible to clients: after
        approval you set your fees and hours, and your profile is listed where
        your licence and eligibility allow. Review timing isn&apos;t promised.{" "}
        <span className="ph">[per review policy]</span>
      </Text>
    </Disclosure>
  );
}

function ReturnHome() {
  return (
    <ButtonLink variant="tertiary" href="/">
      Return to the home page
    </ButtonLink>
  );
}

export default async function AttorneyApplicationPage() {
  // The entry belongs to each request on the server; never prerender or
  // cache it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/apply");
  const entry = await resolveAttorneyApplicationEntry({
    session: SUPABASE_SERVER_SESSION_SOURCE,
    account: ATTORNEY_APPLICATION_ACCOUNT,
    records: ATTORNEY_APPLICATION_RECORDS,
    startConfigured: ATTORNEY_APPLICANT_START_CONFIGURED,
  });
  if (entry.status === "can-start") {
    return (
      <ApplicantFrame
        title="Apply to join Rosuno"
        titleId={TITLE_ID}
        area={null}
        rail={START_RAIL}
        stepNote="One application is kept per account."
        kicker="Before you start"
      >
        <h2 className="h3">Welcome. Here&apos;s how your application works</h2>
        <Text tone="muted">
          Five short sections, and nothing is sent to Rosuno until you submit.
          Your changes are saved as you move between sections, so you can stop
          and come back at any time.
        </Text>
        <WhatYouNeed />
        <HowReviewWorks />
        <form action={startApplication}>
          <input
            type="hidden"
            name={ATTORNEY_APPLICATION_INTENT.field}
            value={ATTORNEY_APPLICATION_INTENT.value}
          />
          <Cluster>
            <Button variant="primary" type="submit">
              Start my application
            </Button>
            <ReturnHome />
          </Cluster>
        </form>
        <p className="xs subtle">
          Next, you&apos;ll secure your account with an authenticator app, then
          start with your personal information. Starting an application
          doesn&apos;t verify or approve you, or make you visible to clients.
        </p>
      </ApplicantFrame>
    );
  }
  if (entry.status === "on-record") {
    // DEV-001 pass 16b: where the application's standing lands (the
    // application opens its first unfinished section); the application
    // itself when the standing can't be read.
    const standing = await resolveAccountStanding(ACCOUNT_STANDING_SOURCES);
    redirect(
      standing.status === "ready" && standing.attorney !== null
        ? ATTORNEY_DESTINATIONS[standing.attorney]
        : "/attorney/professional",
    );
  }
  if (entry.status === "sign-in-required") {
    return (
      <SitePage session="anonymous">
        <ApplicantFrame
          title="Apply to join Rosuno"
          titleId={TITLE_ID}
          area={null}
        >
          <h2 className="h3">Here&apos;s what you&apos;ll need</h2>
          <Text tone="muted">
            Attorneys apply with a Rosuno account whose email address is
            confirmed. New to Rosuno? Create your attorney account first; once
            you confirm your email address, you&apos;ll continue here.
          </Text>
          <WhatYouNeed />
          <HowReviewWorks />
          <Cluster>
            <ButtonLink variant="primary" href="/sign-up?path=attorney">
              Create an attorney account
            </ButtonLink>
            <ButtonLink
              variant="secondary"
              href="/sign-in?continuation=%2Fattorney%2Fapply"
            >
              Sign in
            </ButtonLink>
          </Cluster>
        </ApplicantFrame>
      </SitePage>
    );
  }
  if (entry.status === "denied") {
    return (
      <ApplicantFrame
        title="Attorney application not available"
        titleId={TITLE_ID}
        area={null}
      >
        <Alert
          tone="warning"
          title="No application can be started"
          role="status"
        >
          An attorney application cannot be started for this account. Any other
          access the account has is unchanged.
        </Alert>
        <Cluster>
          <ReturnHome />
        </Cluster>
      </ApplicantFrame>
    );
  }
  return (
    <ApplicantFrame
      title="Attorney application unavailable"
      titleId={TITLE_ID}
      area={null}
    >
      <Alert
        tone="error"
        title="The application could not be checked"
        role="alert"
      >
        Whether an attorney application can be started could not be confirmed
        right now. Please try again later.
      </Alert>
      <Cluster>
        <ReturnHome />
      </Cluster>
    </ApplicantFrame>
  );
}
