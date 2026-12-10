// Policy configuration (MVP-001 S1).
//
// Rendered on the server for every request. A fresh staff identity and the
// database's own capability predicate decide access; the versions listed are
// only those the caller's own session may read under the row policies, one
// page at a time, newest first. The one query value read, page, only asks
// which page to show; the server checks it and shows the first page for
// anything else. Policy changes are offered only on a recorded environment
// that matches this deployment, and development configuration only where
// the database records a development or staging environment.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, Owner › Approvals): the
// design's list of policy versions, each row opening its record, then the
// pager. DEV-001 release 6 pass 18f: the draft form behind one disclosure at
// the top, and the list grouped by type with counts by status. No owner role exists: the Approvals
// destination is this page, for holders of the policy capability.
//
// DEV-001: the development test configuration panel is shown only when the
// workspace offers it: a global policy capability holder, past this page's
// step-up check, on a recorded development or staging environment that
// matches this deployment, where exactly one development regulatory mode
// exists. Its server action checks all of that again.
//
// DEV-001 release 4 (pass 15b; UX plan packages 4 and 8; HOSTED-UX-AUDIT
// S3): filters by type, scope and status (three more query values, each
// checked by the use case against what it offers; anything else filters
// nothing), the scope and effective period in full, times in the viewer's
// own zone, and the new version's settings in the structured editor.

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  DEVELOPMENT_FILTER,
  POLICY_STATUSES,
  resolvePolicyWorkspace,
} from "../../../src/application/staff-configuration.ts";
import {
  resolveDocumentPolicy,
  resolveMaterialDisclosure,
} from "../../../src/application/request-materials.ts";
import { resolvePlatformDefaults } from "../../../src/application/staff-catalogs.ts";
import { STAFF_CATALOG_SOURCES } from "../../../src/infrastructure/staff/staff-catalogs-adapter.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { STAFF_MATERIAL_SOURCES } from "../../../src/infrastructure/workspaces/request-materials-adapter.ts";
import {
  Alert,
  AppForm,
  AppLink,
  Disclosure,
} from "../../../src/presentation/design-system.tsx";
import { DEVELOPMENT_TEST_POLICIES } from "../../../src/presentation/development-test-policy.ts";
import {
  ENVIRONMENT_LABELS,
  POLICY_STATUS_LABELS,
} from "../../../src/presentation/staff-configuration-labels.ts";
import {
  Cell,
  Empty,
  ListBox,
  ListRow,
  Panel,
  PillCell,
} from "../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { BoundNotice, PagerLinks, refusalPage, StaffFrame } from "../frame.tsx";
import {
  CreatePolicyForm,
  DevelopmentTestConfigurationForm,
} from "./forms.tsx";
import { DisclosureForm, DocumentPolicyForm } from "./disclosure-form.tsx";
import { SettingRow } from "./setting-row.tsx";
import { PlatformDefaultsPanel } from "./platform-defaults-panel.tsx";
import { Period, statusOf } from "./policy-parts.tsx";

export const metadata: Metadata = {
  title: "Policy configuration",
  robots: { index: false, follow: false },
};

const COLUMNS = ["Scope", "Version", "Effective", "Status"] as const;

type Row = Extract<
  Awaited<ReturnType<typeof resolvePolicyWorkspace>>,
  { readonly status: "ready" }
>["versions"][number];

// DEV-001 release 6 pass 18f (RECONCILE 18-1): the page's versions by type
// name (alphabetically), each group keeping the list's newest-first order.
function groupsOf(
  versions: readonly Row[],
): readonly { readonly type: string; readonly versions: readonly Row[] }[] {
  const byType = new Map<string, Row[]>();
  for (const version of versions) {
    const list = byType.get(version.type) ?? [];
    list.push(version);
    byType.set(version.type, list);
  }
  return [...byType.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, list]) => ({ type, versions: list }));
}

// The counts by status, in the lifecycle's order, development test versions
// last ("2 Draft · 1 Approved · 3 development test").
function countsOf(versions: readonly Row[]): string {
  const parts: string[] = [];
  for (const status of POLICY_STATUSES) {
    const count = versions.filter(
      (version) => !version.developmentOnly && version.status === status,
    ).length;
    if (count > 0) {
      parts.push(`${count} ${POLICY_STATUS_LABELS[status].label}`);
    }
  }
  const development = versions.filter(
    (version) => version.developmentOnly,
  ).length;
  if (development > 0) {
    parts.push(`${development} development test`);
  }
  return parts.join(" · ");
}

// DEV-001 release 6 pass 18f (RECONCILE 17-4): a development test version's
// label without its "DEV TEST" prefix (its status already says it is a test
// policy); any other label as recorded.
const TEST_PREFIX = /^DEV[ _-]?TEST\s+/i;

function versionLabelOf(version: Row): string {
  if (!version.developmentOnly || !TEST_PREFIX.test(version.label)) {
    return version.label;
  }
  const rest = version.label.replace(TEST_PREFIX, "");
  return rest === "" ? version.label : rest[0].toUpperCase() + rest.slice(1);
}

type Query = string | string[] | undefined;

export default async function PolicyConfigurationPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly page?: Query;
    readonly type?: Query;
    readonly scope?: Query;
    readonly status?: Query;
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/policies", null, searchParams);
  const { page, type, scope, status } = await searchParams;
  const view = await resolvePolicyWorkspace(STAFF_CONFIGURATION_SOURCES, page, {
    type,
    scope,
    status,
  });
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/policies", "Policy configuration");
  }
  // The list's own address with its filters (the pager keeps them).
  const filters = new URLSearchParams();
  for (const [key, value] of Object.entries(view.filter)) {
    if (value !== "") {
      filters.set(key, value);
    }
  }
  const filtered = filters.size > 0;
  const base = filtered
    ? `/staff/policies?${filters.toString()}`
    : "/staff/policies";
  const groups = groupsOf(view.versions);
  // The platform defaults and each jurisdiction's readiness, on the first
  // unfiltered page only; a global holder's view, absent for anyone else.
  // Independent reads, started together.
  const [defaults, disclosure, documentPolicy] = await Promise.all([
    !filtered && view.pager.page === 1
      ? resolvePlatformDefaults(STAFF_CATALOG_SOURCES)
      : null,
    view.canChange ? resolveMaterialDisclosure(STAFF_MATERIAL_SOURCES) : null,
    view.canChange ? resolveDocumentPolicy(STAFF_MATERIAL_SOURCES) : null,
  ]);
  return (
    <StaffFrame
      title="Policies"
      subtitle="The rules the marketplace runs on, who approved them and when they apply."
      lead={
        <p>{`Database environment: ${ENVIRONMENT_LABELS[view.environment]}.`}</p>
      }
      local
    >
      {view.canChange ? null : (
        <Alert tone="warning" title="Policy changes are refused" role="status">
          The database environment is not recorded, or it does not match this
          deployment&apos;s settings. Policy versions can be read, but nothing
          can be created or changed until that is resolved.
        </Alert>
      )}
      {defaults !== null && defaults.status === "ready" ? (
        <PlatformDefaultsPanel view={defaults} />
      ) : null}
      {(disclosure !== null && disclosure.status === "ready") ||
      (documentPolicy !== null && documentPolicy.status === "ready") ? (
        <Panel id="marketplace-controls-title" title="Marketplace controls">
          {disclosure !== null && disclosure.status === "ready" ? (
            <SettingRow
              title="Attorney access to client materials"
              value={disclosure.enabled ? "On" : "Off"}
            >
              <p className="st-emd">
                {disclosure.enabled
                  ? `After accepting a request, an attorney who has given the confirmation (version ${disclosure.version ?? "none"}) can open the client’s note, voice memo and documents.`
                  : "Attorneys cannot open a client’s note, voice memo or documents."}
              </p>
              <DisclosureForm
                enabled={disclosure.enabled}
                version={disclosure.version}
              />
            </SettingRow>
          ) : null}
          {documentPolicy !== null && documentPolicy.status === "ready" ? (
            <SettingRow
              title="Documents a client can add to a booking"
              value={`Up to ${documentPolicy.limits.maxDocuments} · ${Math.round(documentPolicy.limits.maxBytes / 1000)} KB each`}
            >
              <p className="st-emd">
                A client can remove a document until they send the request;
                removed documents are kept by the platform under its
                record-retention rules.
              </p>
              <DocumentPolicyForm
                maxDocuments={documentPolicy.limits.maxDocuments}
                maxKilobytes={Math.round(documentPolicy.limits.maxBytes / 1000)}
              />
            </SettingRow>
          ) : null}
        </Panel>
      ) : null}
      {/* DEV-001 release 6 pass 18f (RECONCILE 17-5): a new version is
          created behind one action at the top, not a permanent panel. */}
      {view.canChange ? (
        view.policyTypes.length === 0 || view.scopes.length === 0 ? (
          <p className="st-emd">
            A new version needs a policy type and a scope you hold the policy
            capability for.
          </p>
        ) : (
          <Disclosure
            summary="Create a draft policy version"
            open={
              view.policyTypes.some(
                (option) => option.value === view.filter.type,
              ) &&
              view.scopes.some((option) => option.value === view.filter.scope)
            }
          >
            <BoundNotice
              complete={view.policyTypesComplete}
              noun="policy types"
            />
            <BoundNotice complete={view.scopesComplete} noun="jurisdictions" />
            {view.developmentAllowed ? (
              <Alert tone="warning" title="Development or staging database">
                {`This database is recorded as a ${view.environment} environment, so development test policies can be created here. A development test policy is not a regulatory requirement: it is never approved and is never selected in production.`}
              </Alert>
            ) : null}
            <CreatePolicyForm
              mode="new"
              policyTypes={view.policyTypes}
              scopes={view.scopes}
              developmentAllowed={view.developmentAllowed}
              regulatoryModes={view.regulatoryModes}
              areas={view.areas}
              initialType={view.filter.type}
              initialScope={view.filter.scope}
            />
          </Disclosure>
        )
      ) : null}
      {/* DEV-001 release 6 pass 18f (RECONCILE 17-6): offered only while it
          can still create a version (the creation skips what exists). */}
      {view.canChange &&
      view.developmentAllowed &&
      view.developmentTest !== null &&
      view.developmentTestMissing > 0 ? (
        <Panel
          id="policy-development-test-title"
          title={DEVELOPMENT_TEST_POLICIES}
        >
          <Alert tone="warning" title="Development-only test values">
            {`These versions only make ${view.environment} testing possible. They decide no product, legal, regulatory or production policy, are created as development configuration in your name, and are refused in production.`}
          </Alert>
          <p className="st-emd">
            {view.developmentTestMissing === 1
              ? "1 test version is not created yet."
              : `${view.developmentTestMissing} test versions are not created yet.`}
          </p>
          <DevelopmentTestConfigurationForm
            jurisdiction={view.developmentTest.jurisdictionLabel}
            regulatoryMode={view.developmentTest.regulatoryModeLabel}
          />
        </Panel>
      ) : null}
      <AppForm
        className="st-pol-filters"
        action="/staff/policies"
        role="search"
        aria-label="Filter policy versions"
      >
        <label className="st-pol-filter">
          <span>Policy type</span>
          <select className="selx" name="type" defaultValue={view.filter.type}>
            <option value="">All types</option>
            {view.filterTypes.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="st-pol-filter">
          <span>Scope</span>
          <select
            className="selx"
            name="scope"
            defaultValue={view.filter.scope}
          >
            <option value="">All scopes</option>
            {view.filterScopes.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="st-pol-filter">
          <span>Status</span>
          <select
            className="selx"
            name="status"
            defaultValue={view.filter.status}
          >
            <option value="">All statuses</option>
            {POLICY_STATUSES.map((value) => (
              <option key={value} value={value}>
                {POLICY_STATUS_LABELS[value].label}
              </option>
            ))}
            <option value={DEVELOPMENT_FILTER}>
              Development test policies
            </option>
          </select>
        </label>
        <span className="st-pol-filterbtns">
          <button className="btn btn-line btn-sm" type="submit">
            Show
          </button>
          {filtered ? (
            <AppLink className="btn btn-quiet btn-sm" href="/staff/policies">
              Clear filters
            </AppLink>
          ) : null}
        </span>
      </AppForm>
      {/* DEV-001 release 6 pass 18f (RECONCILE 18-1, 18-2, 17-4): the
          versions grouped by type, each group with its counts by status;
          each row led by its scope (two versions of one type differ by it),
          then the version's own label (a development test version's
          "DEV TEST" prefix is said once, by its status). */}
      {view.versions.length === 0 && view.pager.page === 1 ? (
        <Empty
          title={
            filtered
              ? "No policy version you can read matches these filters."
              : "There are no policy versions you can read yet."
          }
        />
      ) : (
        <p className="st-emd">
          {`${view.versions.length} ${
            view.versions.length === 1 ? "version" : "versions"
          }${
            view.pager.nextPage === null && view.pager.page === 1
              ? ""
              : " on this page"
          }${filtered ? " matching the filters" : ""}, newest first in each type: ${countsOf(view.versions)}.`}
        </p>
      )}
      {groups.map((group) => (
        <section
          key={group.type}
          className="st-pol-group"
          aria-label={`${group.type} versions`}
        >
          <h2 className="st-pol-gh">
            {group.type}
            <span className="st-pol-gc">{countsOf(group.versions)}</span>
          </h2>
          <div className="st-pol-list">
            <ListBox label={`${group.type} versions`} columns={COLUMNS}>
              {group.versions.map((version) => {
                const state = statusOf(version);
                return (
                  <ListRow
                    key={version.id}
                    href={`/staff/policies/${version.id}`}
                    columns={4}
                  >
                    <Cell label="Scope" strong>
                      {version.jurisdiction}
                    </Cell>
                    <Cell label="Version">{versionLabelOf(version)}</Cell>
                    <Cell label="Effective">
                      <Period
                        from={version.effectiveFrom}
                        until={version.effectiveUntil}
                      />
                    </Cell>
                    <PillCell label="Status" tone={state.tone}>
                      {state.label}
                    </PillCell>
                  </ListRow>
                );
              })}
            </ListBox>
          </div>
        </section>
      ))}
      <PagerLinks
        pager={view.pager}
        base={base}
        noun="policy versions"
        shown={view.versions.length}
      />
    </StaffFrame>
  );
}
