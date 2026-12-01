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
// Verification & documents, Review & submit); one explicit start form (a
// POST: nothing is started by opening a page). An application on record
// continues where its standing lands (the centralized routing's own
// destinations: the application while it is prepared, the applicant
// workspace once it is sent, the attorney workspace once approved).
//
// DEV-001 release 6 (pass 17c1; the owner's directive of 2026-12-01: a short
// welcome: what applicants need, a concise explanation, one primary
// continuation action, no homepage buttons or internal policy placeholders,
// and drafts told apart from what is submitted): what you'll need (three
// lines), the process in three lines and Start my application; no "How review
// works" duplicate, no home link and no footnote. Two-step sign-in is no
// longer the gate right after starting (DEC-20261201-MFA-ACTIVATION): an
// account that has never enrolled a factor fills in and submits its own
// application at its ordinary sign-in, and sets up two-step sign-in as an
// account-preparation task before activation. A newly confirmed attorney
// account lands here through the centralized routing (the registration path
// hint), so the welcome is the attorney's own confirmation landing.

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
  ApplicantFrame,
  railBefore,
} from "../../../src/presentation/applicant-frame.tsx";
import {
  Alert,
  ButtonLink,
  Cluster,
  SubmitButton,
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

// DEV-001 pass 16b: the rail before anything is started: no section can be
// opened yet.
const START_RAIL = railBefore();

// DEV-001 release 6 (pass 17c1): what the application asks for, in three
// lines (the rail beside it names the sections).
function WhatYouNeed() {
  return (
    <ul className="rz-ap-needs rz-ap-needs--list">
      <li>
        <span className="rz-ap-needs__t">Your bar admissions</span>
        <span className="sm muted">
          The state, bar number and admission date of each licence you hold.
        </span>
      </li>
      <li>
        <span className="rz-ap-needs__t">Your liability insurance</span>
        <span className="sm muted">
          The insurer, and the policy details if you have them to hand.
        </span>
      </li>
      <li>
        <span className="rz-ap-needs__t">The areas of law you practise</span>
        <span className="sm muted">
          Each one is reviewed on its own, in each state where you&apos;re
          licensed.
        </span>
      </li>
    </ul>
  );
}

// DEV-001 release 6 (pass 17c1): the process, in three short lines, with
// what starting does not do said once.
function HowItWorks() {
  return (
    <ol className="rz-ap-steps sm">
      <li>Fill in five short sections. Everything is saved as a draft.</li>
      <li>
        Submit when you&apos;re ready: only then is it sent to Rosuno for
        review.
      </li>
      <li>
        Starting or submitting an application doesn&apos;t verify or approve
        you. While Rosuno reviews it, prepare your profile, fees and hours, and
        set up two-step sign-in.
      </li>
    </ol>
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
        kicker="Before you start"
      >
        <h2 className="h3">What you&apos;ll need</h2>
        <WhatYouNeed />
        <HowItWorks />
        <form action={startApplication}>
          <input
            type="hidden"
            name={ATTORNEY_APPLICATION_INTENT.field}
            value={ATTORNEY_APPLICATION_INTENT.value}
          />
          <SubmitButton variant="primary">Start my application</SubmitButton>
        </form>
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
          <h2 className="h3">What you&apos;ll need</h2>
          <WhatYouNeed />
          <HowItWorks />
          <Text tone="muted">
            You apply with a Rosuno attorney account whose email address is
            confirmed.
          </Text>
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
          <ButtonLink variant="secondary" href="/help">
            Help
          </ButtonLink>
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
        <ButtonLink variant="secondary" href="/attorney/apply">
          Try again
        </ButtonLink>
      </Cluster>
    </ApplicantFrame>
  );
}
