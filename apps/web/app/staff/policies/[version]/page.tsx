// One policy version and its authority references (MVP-001 S1).
//
// Rendered on the server for every request. The route segment only names
// which version to look at: a fresh staff identity and the database's own
// capability predicate for the version's scope decide access, and a version
// the caller's session cannot read looks exactly like one that does not
// exist. Only the changes the version's current state allows are offered,
// and only on a recorded environment that matches this deployment; the
// database decides each change again.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, the Approvals record):
// the design's record panel with the status pill, the version and its
// parameters, the authority references, and the lifecycle, revision, end
// and successor forms the state admits, all unchanged.
//
// DEV-001 release 4 (pass 15b; UX plan packages 4 and 8; HOSTED-UX-AUDIT
// S4): the settings in plain words (derived only from the stored values and
// the settings descriptor's labels) instead of the JSON, which stays under
// Technical details; the regulatory mode in words; the superseded version
// as a link; what changed against it, setting by setting; the other
// versions of the same policy; what is not ready for approval beside the
// lifecycle; times in the viewer's own zone; the revision and successor
// forms with the structured editor.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolvePolicyVersion } from "../../../../src/application/staff-configuration.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import {
  parametersApprovable,
  schedulingPolicyWarnings,
} from "../../../../src/application/policy-parameter-schemas.ts";
import {
  Alert,
  AppLink,
  Disclosure,
  Status,
  TextAreaField,
} from "../../../../src/presentation/design-system.tsx";
import { DEVELOPMENT_TEST_POLICY } from "../../../../src/presentation/development-test-policy.ts";
import { LocalTime } from "../../../../src/presentation/local-time.tsx";
import { RecordReference } from "../../../../src/presentation/record-reference.tsx";
import {
  ENVIRONMENT_LABELS,
  POLICY_STATUS_LABELS,
  recordedStateLabel,
} from "../../../../src/presentation/staff-configuration-labels.ts";
import { TryAmounts } from "../../../../src/presentation/try-amounts.tsx";
import { TechnicalDetails } from "../../../../src/presentation/staff-record.tsx";
import {
  Block,
  KeyValues,
  RecordPanel,
} from "../../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import { BoundNotice, refusalPage } from "../../frame.tsx";
import {
  AuthorityReferenceForm,
  CreatePolicyForm,
  DecideReferenceForm,
  EndPolicyForm,
  RevisePolicyForm,
  TransitionPolicyForm,
} from "../forms.tsx";
import {
  Period,
  PolicyHistory,
  SettingsDiff,
  SettingsSummary,
} from "../policy-parts.tsx";

export const metadata: Metadata = {
  title: "Policy version",
  robots: { index: false, follow: false },
};

export default async function PolicyVersionPage({
  params,
}: {
  readonly params: Promise<{ readonly version: string }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/policies/[version]", params);
  const { version } = await params;
  const view = await resolvePolicyVersion(STAFF_CONFIGURATION_SOURCES, version);
  if (view.status !== "ready") {
    return refusalPage(
      view,
      "/staff/policies/[version]",
      "Policy version",
      params,
    );
  }
  const v = view.version;
  const status = POLICY_STATUS_LABELS[v.status];
  const changes = view.canChange;
  const approvable = parametersApprovable(
    v.typeCode,
    v.jurisdictionScoped,
    v.parameters,
  );
  // DEV-001 release 6 staging fixes (P4, RA C6): non-blocking warnings.
  const warnings =
    v.typeCode === "scheduling" ? schedulingPolicyWarnings(v.parameters) : [];
  return (
    <RecordPanel
      titleId="staff-configuration-title"
      title={`${v.type}: ${v.label}`}
      sub="Policy version · times in your own time zone"
      pill={
        v.developmentOnly
          ? { tone: "warning", label: DEVELOPMENT_TEST_POLICY }
          : { tone: status.tone, label: status.label }
      }
      reference={<RecordReference id={v.id} />}
      back={{ href: "/staff/policies", label: "Back to policy versions" }}
    >
      {v.developmentOnly ? (
        <Block>
          {/* DEV-001 release 6 (pass 18e; owner decision #53). */}
          <Alert tone="warning" title={DEVELOPMENT_TEST_POLICY} role="status">
            This version is a development test value, not a regulatory
            requirement: it is never approved, it is selected only in
            development or staging databases (never in production), and it is
            fixed except for a single end.
          </Alert>
        </Block>
      ) : null}
      <Block title="Policy version">
        <KeyValues
          items={[
            ["Scope", v.jurisdiction],
            [
              "Regulatory mode",
              v.regulatoryModeId === null
                ? "None (the whole scope)"
                : v.regulatoryMode === null || v.regulatoryMode === ""
                  ? "A regulatory mode (its name could not be shown)"
                  : v.regulatoryMode,
            ],
            [
              "Status",
              v.developmentOnly ? DEVELOPMENT_TEST_POLICY : status.label,
            ],
            [
              "Effective",
              <Period
                key="effective"
                from={v.effectiveFrom}
                until={v.effectiveUntil}
              />,
            ],
            [
              "Approved",
              v.approvedAt === null ? (
                "Not approved"
              ) : (
                <>
                  <LocalTime at={v.approvedAt} />
                  {` by ${v.approvedBy ?? "staff"}`}
                </>
              ),
            ],
            [
              "Supersedes",
              v.supersedesId === null ? (
                "None"
              ) : view.predecessor === null ? (
                "An earlier version you can't open"
              ) : (
                <AppLink
                  key="supersedes"
                  className="st-link"
                  href={`/staff/policies/${view.predecessor.id}`}
                >
                  {view.predecessor.label}
                </AppLink>
              ),
            ],
            ["Last changed", <LocalTime key="changed" at={v.updatedAt} />],
          ]}
        />
      </Block>
      {changes && view.transitions.length > 0 ? (
        <Block title="Lifecycle">
          {view.transitions.includes("approved") &&
          !view.hasVerifiedReference ? (
            <Alert tone="information">
              Approval needs at least one authority reference verified by staff,
              and an effective start.
            </Alert>
          ) : null}
          {view.transitions.includes("approved") && !approvable ? (
            <Alert tone="warning" title="Not ready for approval" role="status">
              The settings above don&apos;t pass the database&apos;s approval
              check yet (see the list under Settings); approval would be refused
              until they are revised.
            </Alert>
          ) : null}
          {view.transitions.map((target) => (
            <TransitionPolicyForm
              key={target}
              version={v.id}
              expectedUpdatedAt={v.updatedAt}
              target={target}
            />
          ))}
        </Block>
      ) : null}
      <Block title="Settings">
        <SettingsSummary
          typeCode={v.typeCode}
          jurisdictionScoped={v.jurisdictionScoped}
          parameters={v.parameters}
          areas={view.areas}
          developmentOnly={v.developmentOnly}
        />
        {warnings.length === 0 ? null : (
          <Alert tone="information" title="Worth checking" role="status">
            <ul>
              {warnings.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </Alert>
        )}
        <TechnicalDetails
          items={[
            ["Version", v.id],
            ["Policy type code", v.typeCode],
            ...(v.regulatoryModeId === null
              ? []
              : [["Regulatory mode", v.regulatoryModeId] as const]),
            ...(v.supersedesId === null
              ? []
              : [["Supersedes", v.supersedesId] as const]),
            ["Effective from (UTC)", v.effectiveFrom ?? "Not set"],
            ["Effective until (UTC)", v.effectiveUntil ?? "Not set"],
          ]}
        >
          <TextAreaField
            id="policy-parameters"
            label="Settings as JSON"
            rows={10}
            readOnly
            defaultValue={v.parametersText}
          />
        </TechnicalDetails>
      </Block>
      <TryAmounts typeCode={v.typeCode} parameters={v.parameters} />
      {view.predecessor === null ? null : (
        <Block title={`Changes from ${view.predecessor.label}`}>
          <SettingsDiff
            typeCode={v.typeCode}
            jurisdictionScoped={v.jurisdictionScoped}
            before={view.predecessor.parameters}
            after={v.parameters}
            areas={view.areas}
          />
        </Block>
      )}
      <Block title="Versions of this policy">
        <PolicyHistory
          current={v.id}
          history={view.history}
          complete={view.historyComplete}
        />
      </Block>
      <Block title="Authority references">
        <BoundNotice
          complete={view.referencesComplete}
          noun="authority references"
        />
        {view.references.length === 0 ? (
          <p className="st-emd">No authority reference is recorded.</p>
        ) : (
          view.references.map((reference) => {
            const state = recordedStateLabel(reference.status);
            const decisions = (["verified", "rejected"] as const).filter(
              (decision) => decision !== reference.status,
            );
            return (
              <Disclosure
                key={reference.id}
                summary={`${reference.authorityType}: ${reference.sourceTitle}`}
              >
                <KeyValues
                  items={[
                    ["Citation", reference.citation],
                    ["Source address", reference.sourceUri ?? "Not recorded"],
                    [
                      "Retrieved",
                      <LocalTime key="retrieved" at={reference.retrievedAt} />,
                    ],
                    [
                      "Verification",
                      <>
                        <Status tone={state.tone}>{state.label}</Status>
                        {reference.verifiedBy === null
                          ? null
                          : ` (by ${reference.verifiedBy})`}
                      </>,
                    ],
                  ]}
                />
                {changes && view.draftFamily ? (
                  <DecideReferenceForm
                    reference={reference.id}
                    decisions={decisions}
                  />
                ) : null}
              </Disclosure>
            );
          })
        )}
        {changes ? null : (
          <Alert tone="warning" title="Changes are refused here" role="status">
            {`${ENVIRONMENT_LABELS[view.environment]}: policy changes are refused until the database environment is recorded and matches this deployment.`}
          </Alert>
        )}
        {changes && view.draftFamily ? (
          <>
            <Disclosure summary="Add an authority reference">
              <AuthorityReferenceForm version={v.id} />
            </Disclosure>
            <Disclosure summary="Revise this draft">
              <RevisePolicyForm
                version={v.id}
                expectedUpdatedAt={v.updatedAt}
                label={v.label}
                typeCode={v.typeCode}
                jurisdictionScoped={v.jurisdictionScoped}
                parameters={v.parameters}
                effectiveFrom={v.effectiveFrom}
                effectiveUntil={v.effectiveUntil}
                areas={view.areas}
              />
            </Disclosure>
          </>
        ) : null}
      </Block>
      {(changes && view.canEnd) || (changes && view.canSucceed) ? (
        <Block title="End or succeed">
          {changes && view.canEnd ? (
            <Disclosure summary="End this version">
              <EndPolicyForm version={v.id} />
            </Disclosure>
          ) : null}
          {changes && view.canSucceed ? (
            <Disclosure summary="Draft a successor version">
              <CreatePolicyForm
                mode="successor"
                supersedes={v.id}
                typeCode={v.typeCode}
                jurisdictionScoped={v.jurisdictionScoped}
                parameters={v.parameters}
                areas={view.areas}
              />
            </Disclosure>
          ) : null}
        </Block>
      ) : null}
    </RecordPanel>
  );
}
