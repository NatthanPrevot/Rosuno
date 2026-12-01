// The attorney's compliance page (MVP-001 S11 pass 2B; MBS section 18.3
// "compliance").
//
// Rendered on the server for every request and never indexed. The step-up
// gate comes first (MVP-001 S2); then the professional setup's own reads
// decide access and answer the attorney's profile stage, licences (with the
// waitlist state of their jurisdiction and the verification status of each
// claim), insurance, practice-area authorisations and the latest recorded
// Eligibility per jurisdiction and context; the database adds the attorney's
// own record dates (the recorded end dates and the date the latest evidence
// reaches the in-force eligibility policy's stated age) and the discipline
// findings recorded about the attorney. Strictly the attorney's own records:
// never verification evidence content, a reviewer, or another attorney.
// Nothing here verifies, approves, decides eligibility or changes anything;
// claims are changed in the professional profile.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, the attorney
// workspace Compliance & readiness): the workspace frame around the design's
// list of groups (profile, dates to note, licences, insurance, discipline
// findings, practice areas and recorded eligibility), each with what the
// records hold in words. Nothing here verifies, approves or decides. A
// visitor the page does not admit sees the design's signed-out panel.
//
// DEV-001 release 4 (pass 14b; HOSTED-UX-AUDIT A5 and A8, section 4.3 item
// 7): what an approved attorney's Public profile page used to stack below
// its editor lives here, as the applicant status page's cards (pass 13), in
// plain words: where you stand (review, checks, listing, eligibility, each
// a fact of its own), each licence and each insurance policy with its pill,
// the dates to note, practice areas, discipline and the application
// history (the professional setup's own history read and the listing
// readiness read, after the compliance read, each deciding access again).
// Dates are calendar dates in words, instants in the viewer's own zone.
//
// DEV-001 release 5 (the owner's directive of 2026-11-30: attorneys declare
// further licensed jurisdictions after approval): the licences and
// insurance cards link an approved attorney to "Add a licence" and "Add
// insurance" on the Public profile page, where claims are entered (this
// page still changes nothing); a claim withdrawn after a flag is listed as
// withdrawn.

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  resolveApplicationHistory,
  resolveListingReadiness,
  type ApplicationEvent,
  type ClaimVerification,
} from "../../../src/application/attorney-professional.ts";
import { resolveAttorneyCompliance } from "../../../src/application/participant-workspaces.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import { ATTORNEY_PROFESSIONAL_SOURCES } from "../../../src/infrastructure/professional/attorney-professional-adapter.ts";
import { ATTORNEY_WORKSPACE_SOURCES } from "../../../src/infrastructure/workspaces/workspace-adapter.ts";
import {
  RecordRow,
  StatusPill,
} from "../../../src/presentation/applicant-frame.tsx";
import {
  AttorneyGate,
  AttorneyWorkspace,
  Calm,
} from "../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  AppLink,
  ButtonLink,
  Cluster,
  Text,
  type Tone,
} from "../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import {
  AUTHORISATION_LABELS,
  NO_DISCIPLINE,
  WAITLIST_NOTE,
} from "../../../src/presentation/workspace-labels.ts";
import { requireSteppedUp } from "../../account/gate.ts";

export const metadata: Metadata = {
  title: "Compliance",
  robots: { index: false, follow: false },
};

function GateFrame({ children }: { readonly children: ReactNode }) {
  return (
    <AttorneyGate titleId="attorney-compliance-title" title="Compliance">
      {children}
    </AttorneyGate>
  );
}

// A calendar date (a record's own date, with no time of day) in words, the
// same in every time zone: "Dec 31, 2027".
function dateWords(value: string | null | undefined): string | null {
  if (
    value === null ||
    value === undefined ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return null;
  }
  const at = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(at.getTime())
    ? null
    : new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      }).format(at);
}

// A claim's review in plain words (the applicant status page's pills).
// DEV-001 release 5: a claim withdrawn after a flag says so first.
function claimPillOf(claim: {
  readonly verification: ClaimVerification;
  readonly withdrawal?: { readonly replacementId: string | null } | null;
}) {
  if (claim.withdrawal !== undefined && claim.withdrawal !== null) {
    return (
      <StatusPill tone="neutral">
        {claim.withdrawal.replacementId === null ? "Withdrawn" : "Replaced"}
      </StatusPill>
    );
  }
  return checkPill(claim.verification);
}

function checkPill(verification: ClaimVerification) {
  switch (verification) {
    case "source_checked":
      return <StatusPill tone="success">Checked</StatusPill>;
    case "needs_attention":
      return <StatusPill tone="error">Needs attention</StatusPill>;
    default:
      return <StatusPill tone="warning">Waiting for review</StatusPill>;
  }
}

const STAGE_WORDS: Readonly<
  Record<string, { readonly tone: Tone; readonly label: string }>
> = Object.freeze({
  applicant: { tone: "neutral", label: "Not submitted" },
  under_review: { tone: "warning", label: "Under review" },
  approved: { tone: "success", label: "Approved" },
  suspended: { tone: "error", label: "Suspended" },
  removed: { tone: "error", label: "Removed" },
});

const RESULT_WORDS: Readonly<
  Record<string, { readonly tone: Tone; readonly label: string }>
> = Object.freeze({
  eligible: { tone: "success", label: "Eligible" },
  not_eligible: { tone: "error", label: "Not eligible" },
  undetermined: { tone: "warning", label: "Not decided yet" },
  other: { tone: "neutral", label: "Recorded" },
});

const AREA_TONES: Readonly<Record<string, Tone>> = Object.freeze({
  authorised: "success",
  requested: "warning",
  refused: "error",
  suspended: "error",
  revoked: "error",
  withdrawn: "neutral",
});

// One application step in plain words (the professional setup's own
// history words).
function stepWords(event: ApplicationEvent): string {
  switch (event.kind) {
    case "submitted":
      return "Application submitted";
    case "information_requested":
      return "Rosuno asked for more information";
    default:
      return event.stageAfter === "approved"
        ? event.stageBefore === "suspended"
          ? "Reinstated"
          : "Approved"
        : event.stageAfter === "suspended"
          ? "Suspended"
          : event.stageAfter === "removed"
            ? "Removed"
            : "Review stage changed";
  }
}

// One of the applicant status page's cards, in the workspace.
function StatusCard({
  id,
  name,
  title,
  pill,
  wide = false,
  note,
  more,
  children,
}: {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly pill?: ReactNode;
  readonly wide?: boolean;
  readonly note?: ReactNode;
  // DEV-001 release 5: a link below the list (where to add more).
  readonly more?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section
      className={
        wide ? "panel rz-ap-track rz-ap-track--wide" : "panel rz-ap-track"
      }
      aria-labelledby={id}
      id={id.replace(/-title$/, "")}
    >
      <div className="row between rz-ap-track__head">
        <span className="rz-ap-track__name">
          <span className="xs subtle">{name}</span>
          <h2 className="h4" id={id}>
            {title}
          </h2>
        </span>
        {pill}
      </div>
      <ul className="rz-ap-recs">{children}</ul>
      {more === undefined ? null : more}
      {note === undefined ? null : <p className="xs subtle">{note}</p>}
    </section>
  );
}

export default async function AttorneyCompliancePage() {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/compliance");
  const view = await resolveAttorneyCompliance({
    professional: ATTORNEY_PROFESSIONAL_SOURCES,
    workspace: ATTORNEY_WORKSPACE_SOURCES,
  });
  if (view.status === "sign-in-required") {
    return (
      <GateFrame>
        <Text tone="muted">
          Compliance is available only to a signed-in account with an attorney
          profile.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href="/sign-in?continuation=%2Fattorney%2Fcompliance"
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <GateFrame>
        <Alert tone="warning" title="Not available" role="status">
          This account does not have attorney compliance records.
        </Alert>
      </GateFrame>
    );
  }
  if (view.status === "no-application") {
    return (
      <AttorneyWorkspace
        section="compliance"
        titleId="attorney-compliance-title"
        title="Compliance & readiness"
        width="narrow"
      >
        <Calm
          title="No compliance records yet"
          note="This account has no attorney application yet, so there are no compliance records to show."
        />
        <Cluster>
          <ButtonLink variant="secondary" href="/attorney/professional">
            Professional profile
          </ButtonLink>
        </Cluster>
      </AttorneyWorkspace>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "attorney_compliance.unavailable", {
      route: "/attorney/compliance",
      outcome: view.status,
    });
    return (
      <GateFrame>
        <Alert tone="error" title="Something went wrong" role="alert">
          Your compliance records could not be shown right now. Please try again
          later.
        </Alert>
      </GateFrame>
    );
  }
  const { setup, records, alerts, jurisdictionNames } = view;
  // DEV-001 release 4 (pass 14b): the application history and where the
  // profile is listed, read after the compliance read (each deciding access
  // again).
  const [history, readiness] = await Promise.all([
    resolveApplicationHistory(ATTORNEY_PROFESSIONAL_SOURCES),
    resolveListingReadiness(ATTORNEY_PROFESSIONAL_SOURCES),
  ]);
  const recordOf = (id: string) => records.find((r) => r.id === id);
  const findings = records.filter((r) => r.kind === "discipline");
  const claims = [...setup.licenses, ...setup.insurance];
  const checked = claims.filter((c) => c.verification === "source_checked");
  const attention = claims.some((c) => c.verification === "needs_attention");
  const nameOf = (jurisdictionId: string) =>
    setup.licenses.find((l) => l.jurisdictionId === jurisdictionId)
      ?.jurisdiction ??
    jurisdictionNames.get(jurisdictionId) ??
    "a jurisdiction";
  const listed =
    readiness.status === "ready"
      ? readiness.rows.filter((row) => row.listed)
      : null;
  const stage = STAGE_WORDS[setup.stage] ?? STAGE_WORDS.applicant;
  const toNote = alerts.lapsed + alerts.evidenceAged;
  const next = dateWords(alerts.nextDate);
  return (
    <AttorneyWorkspace
      section="compliance"
      titleId="attorney-compliance-title"
      title="Compliance & readiness"
      description="What Rosuno has on record for you, and what it means"
      width="medium"
    >
      <div className="rz aw-crcards">
        <div className="rz-ap-tracks">
          <StatusCard
            id="standing-title"
            name="Overview"
            title="Where you stand"
            wide
            note="Approval, checks, being listed and eligibility are each decided on their own: one doesn’t imply the others."
          >
            <RecordRow
              title="Rosuno review"
              detail="Rosuno reviews every application before it’s approved."
              pill={<StatusPill tone={stage.tone}>{stage.label}</StatusPill>}
            />
            <RecordRow
              title="Licence and insurance checks"
              detail={
                claims.length === 0
                  ? "Nothing to check yet."
                  : `${checked.length} of ${claims.length} checked by Rosuno`
              }
              pill={
                claims.length === 0 ? (
                  <StatusPill tone="neutral">Not started</StatusPill>
                ) : attention ? (
                  <StatusPill tone="error">Needs attention</StatusPill>
                ) : checked.length === claims.length ? (
                  <StatusPill tone="success">Checked</StatusPill>
                ) : (
                  <StatusPill tone="warning">In progress</StatusPill>
                )
              }
            />
            <RecordRow
              title="Shown to clients"
              detail={
                listed === null ? (
                  "This couldn’t be checked right now."
                ) : listed.length === 0 ? (
                  <>
                    {"Clients can’t find you in the directory yet. "}
                    <AppLink
                      className="link"
                      href="/attorney/dashboard#dashboard-listing"
                    >
                      See what’s missing
                    </AppLink>
                  </>
                ) : (
                  `Listed in ${listed
                    .map((row) => nameOf(row.jurisdictionId))
                    .join(", ")}`
                )
              }
              pill={
                listed === null ? (
                  <StatusPill tone="neutral">Unknown</StatusPill>
                ) : listed.length === 0 ? (
                  <StatusPill tone="warning">Not listed</StatusPill>
                ) : (
                  <StatusPill tone="success">Listed</StatusPill>
                )
              }
            />
            {setup.eligibility.map((entry) => {
              const result = RESULT_WORDS[entry.result] ?? RESULT_WORDS.other;
              return (
                <RecordRow
                  key={`${entry.jurisdiction}|${entry.context}`}
                  title={`Eligibility in ${entry.jurisdiction}`}
                  detail={
                    <>
                      {"Decided by Rosuno on "}
                      <LocalTime at={entry.evaluatedAt} style="date" />
                    </>
                  }
                  pill={
                    <StatusPill tone={result.tone}>{result.label}</StatusPill>
                  }
                />
              );
            })}
          </StatusCard>
          <StatusCard
            id="licences-title"
            name="Verification"
            title="Licences"
            note={
              setup.licenses.some((license) => license.waitlist)
                ? WAITLIST_NOTE
                : "Rosuno checks each licence with the licensing authority."
            }
            more={
              // DEV-001 release 5: an approved attorney adds a licence on
              // the Public profile page.
              setup.stage === "approved" && setup.canAddClaims === true ? (
                <p className="sm">
                  <AppLink
                    className="link"
                    href="/attorney/professional#add-claims"
                  >
                    Add a licence
                  </AppLink>
                  {
                    " for another jurisdiction. Where you're listed now doesn't change."
                  }
                </p>
              ) : undefined
            }
          >
            {setup.licenses.length === 0 ? (
              <RecordRow title="No licence is on record." />
            ) : (
              setup.licenses.map((license) => {
                const until = dateWords(
                  recordOf(license.id)?.endsOn ?? license.effectiveUntil,
                );
                return (
                  <RecordRow
                    key={license.id}
                    title={`Licence ${license.licenseNumber} · ${license.jurisdiction}`}
                    detail={[
                      until === null ? null : `Valid until ${until}`,
                      license.observedStatus === null
                        ? null
                        : `Licensing authority: ${license.observedStatus}`,
                      license.waitlist ? "Jurisdiction not open yet" : null,
                    ]
                      .filter((part) => part !== null)
                      .join(" · ")}
                    pill={claimPillOf(license)}
                  />
                );
              })
            )}
          </StatusCard>
          <StatusCard
            id="insurance-title"
            name="Verification"
            title="Insurance"
            note="Rosuno checks each policy against its documents."
            more={
              setup.stage === "approved" && setup.canAddClaims === true ? (
                <p className="sm">
                  <AppLink
                    className="link"
                    href="/attorney/professional#add-claims"
                  >
                    Add insurance
                  </AppLink>
                  {" for a newly licensed jurisdiction."}
                </p>
              ) : undefined
            }
          >
            {setup.insurance.length === 0 ? (
              <RecordRow title="No insurance is on record." />
            ) : (
              setup.insurance.map((record) => {
                const from = dateWords(record.coverageFrom);
                const until = dateWords(
                  recordOf(record.id)?.endsOn ?? record.coverageUntil,
                );
                return (
                  <RecordRow
                    key={record.id}
                    title={`${record.carrierName} · ${record.jurisdiction}`}
                    detail={
                      from === null && until === null
                        ? "Coverage dates not given"
                        : from === null
                          ? `Covered until ${until}`
                          : until === null
                            ? `Covered from ${from}`
                            : `Covered ${from} – ${until}`
                    }
                    pill={claimPillOf(record)}
                  />
                );
              })
            )}
          </StatusCard>
          <StatusCard
            id="dates-title"
            name="Dates"
            title="Dates to note"
            pill={
              toNote > 0 ? (
                <StatusPill tone="warning">{`${toNote} to look at`}</StatusPill>
              ) : (
                <StatusPill tone="success">Nothing passed</StatusPill>
              )
            }
            note="From the dates on your own records. Rosuno doesn’t send reminders from this page."
          >
            {alerts.lapsed === 0 ? null : (
              <RecordRow
                title={
                  alerts.lapsed === 1
                    ? "A licence or policy has passed its end date"
                    : `${alerts.lapsed} licences or policies have passed their end date`
                }
                detail="Contact Rosuno support to update it."
                pill={<StatusPill tone="warning">Passed</StatusPill>}
              />
            )}
            {alerts.evidenceAged === 0 ? null : (
              <RecordRow
                title={
                  alerts.evidenceAged === 1
                    ? "A check is due to be renewed"
                    : `${alerts.evidenceAged} checks are due to be renewed`
                }
                detail="Rosuno renews checks; it may ask you for a document."
                pill={<StatusPill tone="warning">Due</StatusPill>}
              />
            )}
            {alerts.openFindings === 0 ? null : (
              <RecordRow
                title={
                  alerts.openFindings === 1
                    ? "A discipline matter is still open"
                    : `${alerts.openFindings} discipline matters are still open`
                }
                pill={<StatusPill tone="information">Open</StatusPill>}
              />
            )}
            <RecordRow
              title={next === null ? "No upcoming date" : `Next date: ${next}`}
              detail={
                next === null
                  ? "None of your records has an end or renewal date ahead."
                  : "The next end or renewal date on your records."
              }
            />
          </StatusCard>
          <StatusCard
            id="areas-title"
            name="Practice"
            title="Practice areas"
            note="Rosuno approval lets you offer a practice area on Rosuno in one jurisdiction. It isn’t a licence or a specialist certification."
          >
            {setup.authorisations.length === 0 ? (
              <RecordRow title="No practice area requested yet." />
            ) : (
              setup.authorisations.map((entry) => (
                <RecordRow
                  key={entry.id}
                  title={entry.practiceArea}
                  detail={entry.jurisdiction}
                  pill={
                    <StatusPill tone={AREA_TONES[entry.status] ?? "neutral"}>
                      {AUTHORISATION_LABELS[entry.status]}
                    </StatusPill>
                  }
                />
              ))
            )}
            <li className="aw-crlink">
              <AppLink className="link xs" href="/attorney/practice-areas">
                Manage practice areas
              </AppLink>
            </li>
          </StatusCard>
          <StatusCard
            id="discipline-title"
            name="Standing"
            title="Discipline"
            pill={
              findings.length === 0 ? (
                <StatusPill tone="success">None on record</StatusPill>
              ) : undefined
            }
          >
            {findings.length === 0 ? (
              <RecordRow title={NO_DISCIPLINE} />
            ) : (
              findings.map((finding) => {
                const opened = dateWords(finding.startsOn);
                const resolved = dateWords(finding.endsOn);
                return (
                  <RecordRow
                    key={finding.id}
                    title={
                      finding.jurisdictionId === null
                        ? "Discipline matter"
                        : `Discipline matter · ${nameOf(finding.jurisdictionId)}`
                    }
                    detail={[
                      opened === null ? null : `Opened ${opened}`,
                      resolved === null ? null : `Resolved ${resolved}`,
                    ]
                      .filter((part) => part !== null)
                      .join(" · ")}
                    pill={
                      resolved === null ? (
                        <StatusPill tone="information">Open</StatusPill>
                      ) : (
                        <StatusPill tone="neutral">Resolved</StatusPill>
                      )
                    }
                  />
                );
              })
            )}
          </StatusCard>
          <StatusCard
            id="history-title"
            name="Application"
            title="Application history"
            wide
          >
            {history.status !== "ready" ? (
              <RecordRow title="Your application history can’t be shown right now." />
            ) : history.events.length === 0 ? (
              <RecordRow title="Nothing has been submitted yet." />
            ) : (
              history.events.map((event, index) => (
                <RecordRow
                  key={`${event.occurredAt}-${index}`}
                  title={stepWords(event)}
                  detail={<LocalTime at={event.occurredAt} />}
                />
              ))
            )}
            {history.status === "ready" && history.more ? (
              <li className="xs subtle">Only the newest 50 steps are shown.</li>
            ) : null}
          </StatusCard>
        </div>
      </div>
      <Cluster>
        <ButtonLink variant="secondary" href="/attorney/professional">
          Public profile
        </ButtonLink>
      </Cluster>
    </AttorneyWorkspace>
  );
}
