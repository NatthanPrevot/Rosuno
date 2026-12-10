// The reference catalogs' staff pages (DEV-001 release 6, pass 18c; the
// owner's direction of 2026-12-05, DEC-20261205-REFERENCE-CATALOGS).
//
// Presentation only, rendered on the server from what the pages' own use
// cases answered (staff-catalogs.ts, and resolveJurisdiction, resolveLaunch
// and resolvePracticeAreaParts of staff-configuration.ts); it reads nothing
// and decides nothing. The jurisdiction directory and the practice-area
// library are full-width tables with their filters; each jurisdiction and
// each practice area has its own full-width page. Plain words throughout:
// a policy with no approved version is "Not decided" (never a value of its
// own), a part the caller's capability does not open says so, and codes and
// ids are only under "Technical details". Every form is the existing one or
// one of catalog-forms.tsx, posting to its server action, which checks the
// caller again before the database decides.

import {
  identityTypesText,
  type IdentityConfig,
} from "../../src/application/staff-identity.ts";
import { IdentitySettingForm } from "./verification/identity-forms.tsx";
import type { ReactNode } from "react";

import {
  CORE_POLICY_COUNT,
  LIBRARY_STATUSES,
  READINESS,
  readinessOf,
  type AreaJurisdiction,
  type CatalogReference,
  type DirectoryFilter,
  type JurisdictionManagement,
  type JurisdictionOverview,
  type LibraryArea,
  type LibraryFilter,
  type ManagedPolicy,
  type ManagedPolicyType,
} from "../../src/application/staff-catalogs.ts";
import {
  GLOBAL_SCOPE,
  LIFECYCLE_STATES,
  type JurisdictionView,
  type LaunchView,
  type PracticeAreaParts,
} from "../../src/application/staff-configuration.ts";
import { AppForm, AppLink } from "../../src/presentation/app-link.tsx";
import {
  POLICY_TYPE_WORDS,
  policyOutcomeLabel,
  policyOutcomeNote,
  READINESS_LABELS,
  READINESS_NOTES,
  relationWords,
} from "../../src/presentation/catalog-labels.ts";
import { Disclosure, Alert } from "../../src/presentation/design-system.tsx";
import { DEVELOPMENT_TEST_POLICIES } from "../../src/presentation/development-test-policy.ts";
import { LocalTime } from "../../src/presentation/local-time.tsx";
import { RecordedNotice } from "../../src/presentation/recorded-notice.tsx";
import { parameterSummary } from "../../src/presentation/policy-parameter-summary.ts";
import {
  LIFECYCLE_LABELS,
  lifecycleStepsOf,
} from "../../src/presentation/staff-configuration-labels.ts";
import {
  ItemList,
  ItemRow,
  TechnicalDetails,
} from "../../src/presentation/staff-record.tsx";
import {
  Block,
  Cell,
  Empty,
  KeyValues,
  ListBox,
  ListRow,
  Metric,
  Metrics,
  NotAvailableYet,
  Note,
  PillCell,
  QuietNote,
  RecordPanel,
  Steps,
} from "../../src/presentation/staff-workspace.tsx";
import {
  CreateSubcategoryForm,
  PracticeAreaActivityForm,
  PresentationForm,
  SubcategoryChangeForm,
} from "./catalog/forms.tsx";
import {
  DeleteJurisdictionForm,
  DeletePracticeAreaForm,
  RenamePracticeAreaForm,
  RenameSubcategoryForm,
} from "./catalog-forms.tsx";
import { LifecycleForm, ServiceAreaForm } from "./jurisdictions/forms.tsx";

type Facts = Extract<JurisdictionView, { readonly status: "ready" }>;
type Launch = Extract<LaunchView, { readonly status: "ready" }>;
type Parts = Extract<PracticeAreaParts, { readonly status: "ready" }>;

const count = (n: number, one: string, many: string): string =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------
// The jurisdiction directory
// ---------------------------------------------------------------------------

export function DirectoryFilters({
  filter,
}: {
  readonly filter: DirectoryFilter;
}) {
  const filtered =
    filter.q !== "" || filter.status !== "" || filter.readiness !== "";
  return (
    <AppForm
      className="st-pol-filters"
      action="/staff/jurisdictions"
      role="search"
      aria-label="Filter jurisdictions"
    >
      <label className="st-pol-filter">
        <span>Search</span>
        <input
          className="inp"
          type="search"
          name="q"
          defaultValue={filter.q}
          maxLength={80}
          placeholder="State name or code"
        />
      </label>
      <label className="st-pol-filter">
        <span>Marketplace status</span>
        <select className="selx" name="status" defaultValue={filter.status}>
          <option value="">Any status</option>
          {LIFECYCLE_STATES.map((state) => (
            <option key={state} value={state}>
              {LIFECYCLE_LABELS[state].label}
            </option>
          ))}
        </select>
      </label>
      <label className="st-pol-filter">
        <span>Readiness</span>
        <select
          className="selx"
          name="readiness"
          defaultValue={filter.readiness}
        >
          <option value="">Any readiness</option>
          {READINESS.map((value) => (
            <option key={value} value={value}>
              {READINESS_LABELS[value].label}
            </option>
          ))}
        </select>
      </label>
      <span className="st-pol-filterbtns">
        <button className="btn btn-line btn-sm" type="submit">
          Show
        </button>
        {filtered ? (
          <AppLink className="btn btn-quiet btn-sm" href="/staff/jurisdictions">
            Clear filters
          </AppLink>
        ) : null}
      </span>
    </AppForm>
  );
}

const DIRECTORY_COLUMNS = [
  "Jurisdiction",
  "Marketplace status",
  "Readiness",
  "Core policies",
  "Launch gates",
  "Attorneys",
] as const;

// A jurisdiction nobody has started on (still unsupported, no attorney) is
// folded away, so the list leads with the places the marketplace is working on.
const started = (row: JurisdictionOverview): boolean =>
  row.state !== "unsupported" || row.licensedAttorneys > 0;

export function DirectoryTable({
  rows,
  filtered,
}: {
  readonly rows: readonly JurisdictionOverview[];
  readonly filtered: boolean;
}) {
  const active = filtered ? rows : rows.filter(started);
  const idle = filtered ? [] : rows.filter((row) => !started(row));
  return (
    <>
      <DirectoryRows rows={active} filtered={filtered} />
      {idle.length === 0 ? null : (
        <Disclosure
          summary={`${idle.length} ${idle.length === 1 ? "jurisdiction" : "jurisdictions"} not started`}
        >
          <DirectoryRows rows={idle} filtered={true} />
        </Disclosure>
      )}
    </>
  );
}

function DirectoryRows({
  rows,
  filtered,
}: {
  readonly rows: readonly JurisdictionOverview[];
  readonly filtered: boolean;
}) {
  return (
    <div className="st-cat-list">
      <ListBox
        label={
          filtered ? "Jurisdictions matching the filters" : "Jurisdictions"
        }
        columns={DIRECTORY_COLUMNS}
      >
        {rows.length === 0 ? (
          <Empty
            title={
              filtered
                ? "No jurisdiction matches these filters."
                : "No jurisdiction is started yet. Open one below to begin."
            }
          />
        ) : null}
        {rows.map((row) => {
          const readiness = READINESS_LABELS[readinessOf(row)];
          return (
            <ListRow
              key={row.id}
              href={`/staff/jurisdictions/${row.id}`}
              columns={6}
            >
              <Cell label="Jurisdiction" strong>
                {row.name}
              </Cell>
              <PillCell
                label="Marketplace status"
                tone={LIFECYCLE_LABELS[row.state].tone}
              >
                {LIFECYCLE_LABELS[row.state].label}
              </PillCell>
              <PillCell label="Readiness" tone={readiness.tone}>
                {readiness.label}
              </PillCell>
              <Cell label="Core policies">
                {`${row.corePolicies} of ${CORE_POLICY_COUNT} decided`}
              </Cell>
              <Cell label="Launch gates">
                {row.requiredGates === 0
                  ? "—"
                  : `${row.passedGates} of ${row.requiredGates} passed`}
              </Cell>
              <Cell label="Attorneys">
                {row.licensedAttorneys === 0
                  ? "—"
                  : `${row.approvedAttorneys} approved of ${row.licensedAttorneys}`}
              </Cell>
            </ListRow>
          );
        })}
      </ListBox>
    </div>
  );
}

// ---------------------------------------------------------------------------
// One jurisdiction's management page
// ---------------------------------------------------------------------------

function policyOf(
  management: JurisdictionManagement,
  typeCode: ManagedPolicyType,
  scope: "jurisdiction" | "platform",
): ManagedPolicy | null {
  return (
    management.policies.find(
      (policy) => policy.typeCode === typeCode && policy.scope === scope,
    ) ?? null
  );
}

function PolicyItem({
  management,
  policy,
  title,
}: {
  readonly management: JurisdictionManagement;
  readonly policy: ManagedPolicy | null;
  readonly title?: string;
}) {
  if (policy === null) {
    return null;
  }
  const label = policyOutcomeLabel(policy);
  const name =
    title ??
    `${POLICY_TYPE_WORDS[policy.typeCode]}${
      policy.scope === "platform" ? " (all jurisdictions)" : ""
    }`;
  const summary =
    policy.outcome === "selected" && policy.readable
      ? parameterSummary(
          policy.typeCode,
          policy.scope === "jurisdiction",
          policy.parameters,
        )
      : null;
  const scope =
    policy.scope === "platform" ? GLOBAL_SCOPE : management.jurisdiction.id;
  const href =
    policy.versionId === null
      ? `/staff/policies?type=${policy.typeCode}&scope=${scope}`
      : `/staff/policies/${policy.versionId}`;
  return (
    <ItemRow
      title={name}
      status={label}
      detail={
        policy.outcome === "selected" && policy.versionLabel !== null
          ? `${policyOutcomeNote(policy)} Version “${policy.versionLabel}”.`
          : policyOutcomeNote(policy)
      }
    >
      {summary === null || summary.rows.length === 0 ? null : (
        <details className="st-tech">
          <summary>{`See the ${summary.rows.length} settings`}</summary>
          <div className="st-tech-body">
            <KeyValues
              items={summary.rows.map((row) => [row.label, row.value] as const)}
            />
          </div>
        </details>
      )}
      {policy.outcome === "selected" && !policy.readable ? (
        <p className="st-itemd">
          Its settings are shown to holders of the policy configuration
          permission.
        </p>
      ) : null}
      {policy.typeCode === "scheduling" &&
      policy.scope === "jurisdiction" &&
      policy.outcome === "selected" &&
      !policy.inherited ? (
        <p className="st-itemd">
          This jurisdiction overrides the platform default. End this version in
          Policies to inherit the platform default again.
        </p>
      ) : null}
      {management.capabilities.policies ? (
        <p className="st-itemd">
          <AppLink className="st-link" href={href}>
            {policy.versionId === null
              ? "Open in Policies"
              : "Open this version in Policies"}
          </AppLink>
        </p>
      ) : null}
    </ItemRow>
  );
}

// DEV-001 release 6 (pass 18d): one jurisdiction's payments and fees, for
// Money › Payments & fees: the payment flow, the jurisdiction's and the
// platform's fee policies, referral and scheduling as approved (each "Not
// decided" until an approved version applies), then cancellation and
// refunds, which wait for the owner's decisions (#41 to #44). Nothing is
// assumed and nothing is written here.
export function JurisdictionPaymentsAndFees({
  management,
}: {
  readonly management: JurisdictionManagement;
}) {
  return (
    <>
      <Block title="Payments and fees">
        <ItemList label="Payments and fees">
          <PolicyItem
            management={management}
            policy={policyOf(management, "payment_flow", "jurisdiction")}
          />
          <PolicyItem
            management={management}
            policy={policyOf(management, "payment", "jurisdiction")}
          />
          <PolicyItem
            management={management}
            policy={policyOf(management, "fee", "jurisdiction")}
          />
          <PolicyItem
            management={management}
            policy={policyOf(management, "fee", "platform")}
          />
          <PolicyItem
            management={management}
            policy={policyOf(management, "referral", "jurisdiction")}
          />
        </ItemList>
      </Block>
      <Block title="Cancellation and refunds">
        <QuietNote>
          Not decided. Cancellation, refund and the related payment rules wait
          for the owner&apos;s decisions (#41 to #44). Until an approved version
          applies here, no refund or cancellation rule is assumed: a refund is
          only ever requested by a person on the payment record.
        </QuietNote>
        <ItemList label="Cancellation and refunds">
          <PolicyItem
            management={management}
            policy={policyOf(management, "cancellation", "jurisdiction")}
          />
          <PolicyItem
            management={management}
            policy={policyOf(management, "refund", "jurisdiction")}
          />
        </ItemList>
      </Block>
    </>
  );
}

function ReferenceSummary({
  references,
  noun,
}: {
  readonly references: readonly CatalogReference[] | null;
  readonly noun: string;
}) {
  if (references === null) {
    return (
      <Empty
        title="The related records could not be counted right now."
        note="Please try again later. Nothing can be deleted until they are counted."
        small
      />
    );
  }
  return references.length === 0 ? (
    <p className="st-emd">{`Nothing refers to this ${noun}.`}</p>
  ) : (
    <KeyValues
      items={references.map(
        (reference) =>
          [
            relationWords(reference.relation, reference.via),
            reference.count.toLocaleString("en-US"),
          ] as const,
      )}
    />
  );
}

// What is left before this jurisdiction can launch, in one short list with the place to do each thing.
function NextSteps({
  steps,
}: {
  readonly steps: readonly {
    readonly text: string;
    readonly href: string;
    readonly link: string;
  }[];
}) {
  if (steps.length === 0) {
    return (
      <Alert tone="success" title="Nothing left to set up" role="status">
        Every core policy is decided, every required launch gate has passed and
        an attorney is approved. Launching still needs a launch authorization.
      </Alert>
    );
  }
  return (
    <Alert tone="information" title="What is left to do here" role="status">
      <ul className="st-nextsteps">
        {steps.map((step) => (
          <li key={step.text}>
            {step.text}{" "}
            <AppLink className="st-link" href={step.href}>
              {step.link}
            </AppLink>
          </li>
        ))}
      </ul>
    </Alert>
  );
}

export function JurisdictionManagementPage({
  management,
  references,
  facts,
  launch,
  identity,
}: {
  readonly management: JurisdictionManagement;
  readonly references: readonly CatalogReference[] | null;
  // Null when the caller's capability does not open that part.
  readonly facts: Facts | null;
  readonly launch: Launch | null;
  // The identity check's setting; null when it could not be read.
  readonly identity: IdentityConfig | null;
}) {
  const j = management.jurisdiction;
  const overview = management.overview;
  const readiness = overview === null ? null : readinessOf(overview);
  // Release 6 staging fixes: each core policy as the marketplace resolves
  // it (the database answers mode-bound policies for the jurisdiction's
  // active regulatory mode); "Who can be booked" is platform-wide, because
  // the marketplace applies only the version for all jurisdictions.
  const core = (
    [
      ["eligibility", "jurisdiction"],
      ["fee", "jurisdiction"],
      ["payment_flow", "jurisdiction"],
      ["scheduling", "jurisdiction"],
      ["bookability", "platform"],
      ["referral", "jurisdiction"],
    ] as const
  ).map(([type, scope]) => ({
    type,
    policy: policyOf(management, type, scope),
  }));
  // DEV-001 release 6 (pass 18e; owner decision #53): the policies a
  // development test version answers, told apart from decided ones.
  const testPolicies = management.policies.filter(
    (policy) =>
      policy.outcome === "selected" && policy.developmentOnly === true,
  );
  const coreTests = core.filter(
    ({ policy }) =>
      policy?.outcome === "selected" && policy.developmentOnly === true,
  ).length;
  const deletable =
    management.capabilities.configure &&
    j.state === "unsupported" &&
    references !== null &&
    references.length === 0;
  return (
    <div className="st-cat-page">
      <RecordPanel
        titleId="jurisdiction-management-title"
        title={j.name}
        sub={j.regionType}
        pill={{
          tone: LIFECYCLE_LABELS[j.state].tone,
          label: LIFECYCLE_LABELS[j.state].label,
        }}
        reference={j.code}
        back={{ href: "/staff/jurisdictions", label: "All jurisdictions" }}
        headingLevel={2}
      >
        {/* DEV-001 release 6 staging fixes: a recorded lifecycle, service
            area, launch gate, evaluation or authorization change says so
            here, whichever folded form made it. */}
        <RecordedNotice />
        <nav className="st-cat-toc" aria-label="On this page">
          <AppLink href="#status">Marketplace status</AppLink>
          <AppLink href="#areas">Practice areas</AppLink>
          <AppLink href="#attorneys">Attorney requirements</AppLink>
          <AppLink href="#payments">Payments and fees</AppLink>
          <AppLink href="#cancellation">Cancellation and refunds</AppLink>
          <AppLink href="#verification">Verification</AppLink>
          <AppLink href="#readiness">Readiness</AppLink>
        </nav>
        {overview === null ? null : (
          <Metrics label={`${j.name} at a glance`} count={4}>
            <Metric
              label="Readiness"
              value={
                readiness === null ? "—" : READINESS_LABELS[readiness].label
              }
              note={readiness === null ? undefined : READINESS_NOTES[readiness]}
            />
            <Metric
              label="Core policies decided"
              value={`${overview.corePolicies} of ${CORE_POLICY_COUNT}`}
              note={
                coreTests === 0
                  ? undefined
                  : `${coreTests} by a development test policy (never in production)`
              }
            />
            <Metric
              label="Required launch gates passed"
              value={
                overview.requiredGates === 0
                  ? "None defined"
                  : `${overview.passedGates} of ${overview.requiredGates}`
              }
            />
            <Metric
              label="Attorneys approved"
              value={`${overview.approvedAttorneys} of ${overview.licensedAttorneys}`}
              note={overview.listed ? "Listed in the directory" : undefined}
            />
          </Metrics>
        )}
        {overview === null ? null : (
          <NextSteps
            steps={[
              ...core
                .filter(({ policy }) => policy?.outcome !== "selected")
                .map(({ type, policy }) => ({
                  text: `Decide ${POLICY_TYPE_WORDS[type].toLowerCase()}: no approved version applies yet.`,
                  href:
                    policy?.scope === "platform"
                      ? `/staff/policies?type=${type}&scope=${GLOBAL_SCOPE}`
                      : `/staff/policies?type=${type}&scope=${j.id}`,
                  link: "Open in Policies",
                })),
              ...(overview.requiredGates === 0
                ? [
                    {
                      text: "No launch gate is defined yet. Ready needs at least one required gate, passed.",
                      href: `/staff/launch/${j.id}`,
                      link: "Launch gates",
                    },
                  ]
                : []),
              ...(overview.requiredGates > overview.passedGates
                ? [
                    {
                      text: `${overview.requiredGates - overview.passedGates} required launch ${overview.requiredGates - overview.passedGates === 1 ? "gate has" : "gates have"} not passed.`,
                      href: `/staff/launch/${j.id}`,
                      link: "Launch gates",
                    },
                  ]
                : []),
              ...(overview.approvedAttorneys === 0
                ? [
                    {
                      text: "No attorney is approved here yet, so nothing can be offered.",
                      href: "/staff/verification",
                      link: "Verification",
                    },
                  ]
                : []),
            ]}
          />
        )}
        {testPolicies.length === 0 ? null : (
          <Alert tone="warning" title={DEVELOPMENT_TEST_POLICIES} role="status">
            {`${testPolicies.length === 1 ? "One policy here is" : `${testPolicies.length} policies here are`} answered by a development test version: a test value for this development or staging database, not a regulatory requirement. It never applies in production, and launching here for real needs approved versions.`}
          </Alert>
        )}

        <Block title="Marketplace status" id="status">
          <Steps label="Marketplace status" steps={lifecycleStepsOf(j.state)} />
          <KeyValues
            items={[
              ["Status", LIFECYCLE_LABELS[j.state].label],
              [
                "Launch authorization",
                overview === null
                  ? "Not shown"
                  : overview.authorizationActive
                    ? "Active"
                    : "None active",
              ],
              [
                "Regulatory mode",
                management.capabilities.policies
                  ? management.modes.length === 0
                    ? "None assigned"
                    : management.modes
                        .map((mode) => `${mode.name} (${mode.approvalStatus})`)
                        .join(", ")
                  : "Shown to holders of the policy configuration permission",
              ],
              [
                "Consultations",
                management.timingReady === null
                  ? "Not shown"
                  : management.timingReady
                    ? "Offered: the timing configuration is complete"
                    : "Not offered: the timing configuration is incomplete. Add or complete a Scheduling version here, or a platform default.",
              ],
            ]}
          />
          <Note>
            A jurisdiction goes live only when every required launch gate has
            passed and a launch is authorized; nothing here activates it.
          </Note>
          {facts === null ? (
            <NotAvailableYet
              what={["Change the marketplace status"]}
              reason="you don't have permission to manage this jurisdiction's configuration."
            />
          ) : (
            <details className="st-tech st-act-details">
              <summary>Change the marketplace status</summary>
              <div className="st-tech-body">
                <LifecycleForm
                  jurisdiction={facts.jurisdiction.id}
                  expectedUpdatedAt={facts.jurisdiction.updatedAt}
                  targets={facts.targets}
                />
              </div>
            </details>
          )}
          <div className="st-links">
            {launch === null ? null : (
              <AppLink
                className="btn btn-line btn-sm"
                href={`/staff/launch/${j.id}`}
              >
                Launch gates and authorization
              </AppLink>
            )}
          </div>
          {facts === null ? null : (
            <details className="st-tech st-act-details">
              <summary>
                {`Service areas (${facts.serviceAreas.length}${
                  facts.serviceAreasComplete ? "" : "+"
                })`}
              </summary>
              <div className="st-tech-body">
                {facts.serviceAreas.length === 0 ? (
                  <p className="st-emd">No service area is recorded.</p>
                ) : (
                  <ItemList label="Service areas">
                    {facts.serviceAreas.map((area) => (
                      <ItemRow
                        key={area.id}
                        title={area.name}
                        detail={
                          <>
                            {"From "}
                            <LocalTime at={area.activeFrom} style="date" />
                            {area.activeUntil === null ? (
                              ", no end"
                            ) : (
                              <>
                                {" to "}
                                <LocalTime at={area.activeUntil} style="date" />
                              </>
                            )}
                          </>
                        }
                      />
                    ))}
                  </ItemList>
                )}
                <ServiceAreaForm jurisdiction={j.id} />
              </div>
            </details>
          )}
        </Block>

        <Block title="Practice areas" id="areas">
          {management.areas.length === 0 ? (
            <p className="st-emd">
              No attorney has a practice-area record here yet. Attorneys request
              the practice areas they offer in each jurisdiction; staff decide
              each request.
            </p>
          ) : (
            <ItemList label={`Practice areas in ${j.name}`}>
              {management.areas.map((area) => (
                <ItemRow
                  key={area.id}
                  title={
                    management.capabilities.configure ? (
                      <AppLink
                        className="st-link"
                        href={`/staff/catalog/${area.id}`}
                      >
                        {area.name}
                      </AppLink>
                    ) : (
                      area.name
                    )
                  }
                  status={
                    area.authorised > 0
                      ? { tone: "success", label: "Offered" }
                      : area.openRequests > 0
                        ? { tone: "warning", label: "Requested" }
                        : { tone: "neutral", label: "Not offered" }
                  }
                  detail={`${count(area.authorised, "attorney authorised", "attorneys authorised")} · ${count(
                    area.openRequests,
                    "open request",
                    "open requests",
                  )} · ${count(area.denied, "denied request", "denied requests")}${
                    area.active ? "" : " · retired from the library"
                  }`}
                />
              ))}
            </ItemList>
          )}
          <ItemList label="Practice-area request policies">
            <PolicyItem
              management={management}
              policy={policyOf(
                management,
                "practice_area_request",
                "jurisdiction",
              )}
            />
            <PolicyItem
              management={management}
              policy={policyOf(management, "practice_area_request", "platform")}
            />
          </ItemList>
          <div className="st-links">
            <AppLink
              className="btn btn-quiet btn-sm"
              href="/staff/verification/practice-areas"
            >
              Requests for practice areas
            </AppLink>
            {management.capabilities.configure ? (
              <AppLink className="btn btn-quiet btn-sm" href="/staff/catalog">
                Practice-area library
              </AppLink>
            ) : null}
          </div>
        </Block>

        <Block title="Attorney requirements" id="attorneys">
          <QuietNote>
            What an attorney must meet to be listed here is set by the approved
            eligibility policy. Rosuno adds no legal requirement of its own.
          </QuietNote>
          <ItemList label="Attorney requirements">
            <PolicyItem
              management={management}
              policy={policyOf(management, "eligibility", "jurisdiction")}
            />
            <PolicyItem
              management={management}
              policy={policyOf(management, "bookability", "platform")}
            />
            <PolicyItem
              management={management}
              policy={policyOf(management, "engagement", "jurisdiction")}
            />
            <PolicyItem
              management={management}
              policy={policyOf(management, "profile_photo", "platform")}
            />
          </ItemList>
        </Block>

        <Block title="Payment architecture and platform fees" id="payments">
          <ItemList label="Payments and fees">
            <PolicyItem
              management={management}
              policy={policyOf(management, "payment_flow", "jurisdiction")}
            />
            <PolicyItem
              management={management}
              policy={policyOf(management, "payment", "jurisdiction")}
            />
            <PolicyItem
              management={management}
              policy={policyOf(management, "fee", "jurisdiction")}
            />
            <PolicyItem
              management={management}
              policy={policyOf(management, "fee", "platform")}
            />
            <PolicyItem
              management={management}
              policy={policyOf(management, "referral", "jurisdiction")}
            />
            <PolicyItem
              management={management}
              policy={policyOf(management, "scheduling", "jurisdiction")}
            />
          </ItemList>
        </Block>

        <Block title="Cancellation and refunds" id="cancellation">
          <QuietNote>
            Cancellation and refund rules are owner decisions (#41 and #42).
            Until an approved version applies here, nothing is decided and no
            rule is assumed.
          </QuietNote>
          <ItemList label="Cancellation and refunds">
            <PolicyItem
              management={management}
              policy={policyOf(management, "cancellation", "jurisdiction")}
            />
            <PolicyItem
              management={management}
              policy={policyOf(management, "refund", "jurisdiction")}
            />
            <PolicyItem
              management={management}
              policy={policyOf(management, "complaint", "jurisdiction")}
            />
          </ItemList>
        </Block>

        <Block title="Verification requirements" id="verification">
          <KeyValues
            items={[
              [
                "Identity check on applications",
                identity === null
                  ? "Not shown"
                  : identity.required
                    ? `On: ${identity.idTypes.map((t) => t.label).join(", ")}${identity.dateOfBirthRequired ? ", with date of birth" : ""}`
                    : "Off. Nothing is asked until you set it up below.",
              ],
              [
                "Licence verification",
                "Each attorney's licence in this jurisdiction is checked by staff in Applications & verification before the attorney is approved here.",
              ],
              [
                "Licences on record",
                overview === null
                  ? "Not shown"
                  : `${overview.approvedAttorneys} approved of ${overview.licensedAttorneys}`,
              ],
            ]}
          />
          {identity === null || facts === null ? null : (
            <details className="st-tech st-act-details">
              <summary>Set up the identity check</summary>
              <div className="st-tech-body">
                <IdentitySettingForm
                  jurisdiction={j.id}
                  required={identity.required}
                  dateOfBirthRequired={identity.dateOfBirthRequired}
                  types={identityTypesText(identity)}
                />
              </div>
            </details>
          )}
          <div className="st-links">
            <AppLink
              className="btn btn-quiet btn-sm"
              href="/staff/verification"
            >
              Applications &amp; verification
            </AppLink>
          </div>
        </Block>

        <Block title="Readiness checklist" id="readiness">
          <Steps
            label="Readiness checklist"
            steps={[
              ...core.map(({ type, policy }) => ({
                label: `${POLICY_TYPE_WORDS[type]} decided`,
                // A development test version never applies in production, so
                // it is shown as under way, never as decided.
                state:
                  policy?.outcome !== "selected"
                    ? ("todo" as const)
                    : policy.developmentOnly === true
                      ? ("cur" as const)
                      : ("done" as const),
                note:
                  policy === null
                    ? "Not shown."
                    : policyOutcomeLabel(policy).label,
              })),
              {
                label: "Required launch gates passed",
                state:
                  overview !== null &&
                  overview.requiredGates > 0 &&
                  overview.passedGates === overview.requiredGates
                    ? "done"
                    : "todo",
                note:
                  overview === null
                    ? "Not shown."
                    : overview.requiredGates === 0
                      ? "No launch gate is defined yet."
                      : `${overview.passedGates} of ${overview.requiredGates} passed.`,
              },
              {
                label: "Launch authorized",
                state: overview?.authorizationActive === true ? "done" : "todo",
              },
              {
                label: "Live",
                state: j.state === "live" ? "done" : "todo",
              },
            ]}
          />
          <Note>
            These are the conditions the database itself checks. The checklist
            shows facts only; it activates nothing.
          </Note>
        </Block>

        {management.capabilities.configure ? (
          <Block title="Related records and removal">
            <ReferenceSummary references={references} noun="jurisdiction" />
            {deletable ? (
              <details className="st-tech st-act-details">
                <summary>Delete this jurisdiction</summary>
                <div className="st-tech-body">
                  <DeleteJurisdictionForm jurisdiction={j.id} name={j.name} />
                </div>
              </details>
            ) : (
              <Note>
                {j.state !== "unsupported"
                  ? "Only an unsupported jurisdiction that nothing refers to can be deleted. To stop using this one, change its marketplace status to Suspended; its history is kept."
                  : "Records refer to this jurisdiction, so it is kept. To stop using it, change its marketplace status to Suspended; its history is kept."}
              </Note>
            )}
          </Block>
        ) : null}

        <Block>
          <TechnicalDetails
            items={[
              ["Jurisdiction", j.id],
              ["Code", j.code],
              ["Lifecycle state", j.state],
              ["Last changed", j.updatedAt],
              ...management.modes.map(
                (mode) => [`Regulatory mode ${mode.name}`, mode.code] as const,
              ),
              ...management.policies
                .filter((policy) => policy.versionId !== null)
                .map(
                  (policy) =>
                    [
                      `${POLICY_TYPE_WORDS[policy.typeCode]} (${policy.scope})`,
                      `${policy.versionId} · ${policy.status ?? ""}${
                        policy.effectiveFrom === null
                          ? ""
                          : ` · from ${policy.effectiveFrom}`
                      }`,
                    ] as const,
                ),
              ...management.policies
                .filter((policy) => policy.outcome !== "selected")
                .map(
                  (policy) =>
                    [
                      `${POLICY_TYPE_WORDS[policy.typeCode]} (${policy.scope})`,
                      policy.outcome,
                    ] as const,
                ),
            ]}
          />
        </Block>
      </RecordPanel>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The practice-area library
// ---------------------------------------------------------------------------

export function LibraryFilters({ filter }: { readonly filter: LibraryFilter }) {
  const filtered = filter.q !== "" || filter.status !== "";
  return (
    <AppForm
      className="st-pol-filters"
      action="/staff/catalog"
      role="search"
      aria-label="Filter practice areas"
    >
      <label className="st-pol-filter">
        <span>Search</span>
        <input
          className="inp"
          type="search"
          name="q"
          defaultValue={filter.q}
          maxLength={80}
          placeholder="Practice area"
        />
      </label>
      <label className="st-pol-filter">
        <span>Status</span>
        <select className="selx" name="status" defaultValue={filter.status}>
          <option value="">Active and retired</option>
          {LIBRARY_STATUSES.map((status) => (
            <option key={status} value={status}>
              {status === "active" ? "Active" : "Retired (inactive)"}
            </option>
          ))}
        </select>
      </label>
      <span className="st-pol-filterbtns">
        <button className="btn btn-line btn-sm" type="submit">
          Show
        </button>
        {filtered ? (
          <AppLink className="btn btn-quiet btn-sm" href="/staff/catalog">
            Clear filters
          </AppLink>
        ) : null}
      </span>
    </AppForm>
  );
}

const LIBRARY_COLUMNS = [
  "Practice area",
  "Status",
  "Specializations",
  "Attorneys",
  "Jurisdictions",
  "Open requests",
] as const;

export function LibraryTable({
  areas,
  filtered,
}: {
  readonly areas: readonly LibraryArea[];
  readonly filtered: boolean;
}) {
  return (
    <div className="st-cat-list">
      <ListBox
        label={
          filtered ? "Practice areas matching the filters" : "Practice areas"
        }
        columns={LIBRARY_COLUMNS}
      >
        {areas.length === 0 ? (
          <Empty
            title={
              filtered
                ? "No practice area matches these filters."
                : "The library has no practice area yet."
            }
          />
        ) : null}
        {areas.map((area) => (
          <ListRow key={area.id} href={`/staff/catalog/${area.id}`} columns={6}>
            <Cell label="Practice area" strong>
              {area.name}
            </Cell>
            <PillCell label="Status" tone={area.active ? "success" : "neutral"}>
              {area.active ? "Active" : "Retired"}
            </PillCell>
            <Cell label="Specializations">
              {area.subcategories === 0
                ? "None"
                : `${area.activeSubcategories} on of ${area.subcategories}`}
            </Cell>
            <Cell label="Attorneys">{String(area.attorneys)}</Cell>
            <Cell label="Jurisdictions">{String(area.jurisdictions)}</Cell>
            <Cell label="Open requests">{String(area.openRequests)}</Cell>
          </ListRow>
        ))}
      </ListBox>
    </div>
  );
}

// ---------------------------------------------------------------------------
// One practice area's page
// ---------------------------------------------------------------------------

const AREA_JURISDICTION_COLUMNS = [
  "Jurisdiction",
  "Marketplace status",
  "Attorneys authorised",
  "Open requests",
  "Denied",
] as const;

function AreaJurisdictions({
  rows,
}: {
  readonly rows: readonly AreaJurisdiction[] | null;
}): ReactNode {
  if (rows === null) {
    return (
      <Empty
        title="Availability by jurisdiction could not be shown right now."
        note="Please try again later."
        small
      />
    );
  }
  if (rows.length === 0) {
    return (
      <p className="st-emd">
        No attorney offers or has requested this practice area in any
        jurisdiction yet.
      </p>
    );
  }
  return (
    <ListBox
      label="Availability by jurisdiction"
      columns={AREA_JURISDICTION_COLUMNS}
    >
      {rows.map((row) => (
        <ListRow
          key={row.id}
          href={`/staff/jurisdictions/${row.id}`}
          columns={5}
        >
          <Cell label="Jurisdiction" strong>
            {row.name}
          </Cell>
          <PillCell
            label="Marketplace status"
            tone={LIFECYCLE_LABELS[row.state].tone}
          >
            {LIFECYCLE_LABELS[row.state].label}
          </PillCell>
          <Cell label="Attorneys authorised">{String(row.authorised)}</Cell>
          <Cell label="Open requests">{String(row.openRequests)}</Cell>
          <Cell label="Denied">{String(row.denied)}</Cell>
        </ListRow>
      ))}
    </ListBox>
  );
}

export function PracticeAreaPage({
  area,
  jurisdictions,
  references,
  parts,
}: {
  readonly area: LibraryArea;
  readonly jurisdictions: readonly AreaJurisdiction[] | null;
  readonly references: readonly CatalogReference[] | null;
  readonly parts: Parts | null;
}) {
  const subcategories = parts?.subcategories ?? null;
  const deletable =
    !area.referenced && references !== null && references.length === 0;
  return (
    <div className="st-cat-page">
      <RecordPanel
        titleId="practice-area-title"
        title={area.name}
        sub="Practice area in the library"
        pill={
          area.active
            ? { tone: "success", label: "Active" }
            : { tone: "neutral", label: "Retired" }
        }
        back={{ href: "/staff/catalog", label: "Practice-area library" }}
      >
        <Metrics label={`${area.name} at a glance`} count={4}>
          <Metric
            label="Specializations on"
            value={`${area.activeSubcategories} of ${area.subcategories}`}
          />
          <Metric label="Attorneys authorised" value={String(area.attorneys)} />
          <Metric label="Jurisdictions" value={String(area.jurisdictions)} />
          <Metric
            label="Open requests"
            value={String(area.openRequests)}
            href="/staff/verification/practice-areas"
          />
        </Metrics>

        <Block title="Name and status">
          <RenamePracticeAreaForm area={area.id} name={area.name} />
          <KeyValues
            items={[
              [
                "Status",
                area.active
                  ? "Active: attorneys can request it and clients can choose it."
                  : "Retired: no longer offered for new requests; existing records keep it.",
              ],
            ]}
          />
          <div className="st-links">
            <PracticeAreaActivityForm area={area.id} active={area.active} />
          </div>
          <Note>
            Making a practice area active only lists it in the library; each
            attorney&apos;s request to offer it is still decided per
            jurisdiction, and nothing here authorises anyone.
          </Note>
        </Block>

        <Block title="Specializations">
          {subcategories === null ? (
            <Empty
              title="Specializations could not be shown right now."
              note="Please try again later."
              small
            />
          ) : subcategories.length === 0 ? (
            <p className="st-emd">No specialization yet.</p>
          ) : (
            <ItemList label={`Specializations of ${area.name}`}>
              {subcategories.map((sub) => (
                <ItemRow
                  key={sub.id}
                  title={sub.name}
                  status={
                    sub.active
                      ? { tone: "success", label: "On" }
                      : { tone: "neutral", label: "Off" }
                  }
                  detail={
                    sub.approvalRequired
                      ? "Approval required: choosing it needs a verification decision."
                      : "No approval needed."
                  }
                >
                  <details className="st-tech st-act-details">
                    <summary>Change</summary>
                    <div className="st-tech-body">
                      <RenameSubcategoryForm
                        subcategory={sub.id}
                        updatedAt={sub.updatedAt}
                        name={sub.name}
                      />
                      <div className="st-links">
                        <SubcategoryChangeForm
                          subcategory={sub.id}
                          updatedAt={sub.updatedAt}
                          active={sub.active}
                          approvalRequired={sub.approvalRequired}
                          change="active"
                        />
                        <SubcategoryChangeForm
                          subcategory={sub.id}
                          updatedAt={sub.updatedAt}
                          active={sub.active}
                          approvalRequired={sub.approvalRequired}
                          change="approval"
                        />
                      </div>
                    </div>
                  </details>
                </ItemRow>
              ))}
            </ItemList>
          )}
          {subcategories === null ? null : (
            <details className="st-tech st-act-details">
              <summary>Add specializations</summary>
              <div className="st-tech-body">
                <CreateSubcategoryForm area={area.id} />
              </div>
            </details>
          )}
        </Block>

        <Block title="Availability by jurisdiction">
          <AreaJurisdictions rows={jurisdictions} />
        </Block>

        <Block title="Home page text">
          {parts !== null && parts.presentationReadable ? (
            <details className="st-tech st-act-details">
              <summary>
                {parts.presentation?.summary === undefined ||
                parts.presentation.summary === null
                  ? "Add home page text"
                  : "Edit home page text"}
              </summary>
              <div className="st-tech-body">
                <PresentationForm
                  area={area.id}
                  summary={parts.presentation?.summary ?? null}
                  examples={parts.presentation?.examples ?? []}
                  updatedAt={parts.presentation?.updatedAt ?? null}
                />
              </div>
            </details>
          ) : (
            <Empty
              title="Home page text could not be shown right now."
              note="Please try again later."
              small
            />
          )}
        </Block>

        <Block title="Related records and removal">
          <ReferenceSummary references={references} noun="practice area" />
          {deletable ? (
            <details className="st-tech st-act-details">
              <summary>Delete this practice area</summary>
              <div className="st-tech-body">
                <DeletePracticeAreaForm area={area.id} name={area.name} />
              </div>
            </details>
          ) : (
            <Note>
              {area.active
                ? "Records refer to this practice area, so it is kept. To stop offering it, make it inactive (retire it); its history is kept."
                : "Records refer to this practice area, so it is kept, retired. Its history is kept."}
            </Note>
          )}
        </Block>

        <Block>
          <TechnicalDetails
            items={[
              ["Practice area", area.id],
              ["Code", area.code],
              ...(subcategories ?? []).map(
                (sub) => [`${sub.name} code`, sub.code] as const,
              ),
            ]}
          />
        </Block>
      </RecordPanel>
    </div>
  );
}
