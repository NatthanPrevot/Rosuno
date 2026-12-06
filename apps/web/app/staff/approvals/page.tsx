// The approvals center (DEV-001 release 6, pass 18d; the owner's direction:
// one Approvals page with Pending decisions, Configuration, History and
// Diagnostics over the existing data and writes).
//
// Rendered on the server for every request. Every tab is the policy
// workspace's own use case (resolvePolicyWorkspace: a fresh staff identity,
// the database's capability predicate and the row policies decide which
// versions the caller reads), filtered by status: Pending decisions lists
// the versions in internal or counsel review; Configuration the approved,
// scheduled and active versions; History the suspended and retired ones;
// Diagnostics what the workspace knows about the database environment and
// whether policy changes are accepted here. Each version opens its record,
// where the existing review, approval and lifecycle forms are. Nothing is
// written on this page. The query values read, tab and page, only choose
// the tab and the page; anything else shows Pending decisions, page 1.

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  resolvePolicyWorkspace,
  type PolicyRow,
  type PolicyStatus,
} from "../../../src/application/staff-configuration.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { Alert, AppLink } from "../../../src/presentation/design-system.tsx";
import {
  ENVIRONMENT_LABELS,
  POLICY_STATUS_LABELS,
} from "../../../src/presentation/staff-configuration-labels.ts";
import {
  Cell,
  Empty,
  KeyValues,
  ListBox,
  ListRow,
  Panel,
  PillCell,
  TabLinks,
} from "../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { refusalPage, StaffFrame } from "../frame.tsx";
import { Period, statusOf } from "../policies/policy-parts.tsx";

export const metadata: Metadata = {
  title: "Approvals",
  robots: { index: false, follow: false },
};

const TABS = Object.freeze({
  pending: {
    label: "Pending decisions",
    statuses: ["internal_review", "counsel_review"],
    empty: "Nothing is waiting for a decision.",
  },
  configuration: {
    label: "Configuration",
    statuses: ["approved", "scheduled", "active"],
    empty: "No approved policy version is recorded yet.",
  },
  history: {
    label: "History",
    statuses: ["suspended", "retired"],
    empty: "No version has been suspended or retired yet.",
  },
  diagnostics: {
    label: "Diagnostics",
    statuses: [],
    empty: "",
  },
} as const satisfies Record<
  string,
  {
    readonly label: string;
    readonly statuses: readonly PolicyStatus[];
    readonly empty: string;
  }
>);
type Tab = keyof typeof TABS;
const TAB_KEYS = Object.keys(TABS) as Tab[];
const COLUMNS = ["Policy type", "Scope", "Effective", "Status"] as const;

function tabOf(value: unknown): Tab {
  return typeof value === "string" && (TAB_KEYS as string[]).includes(value)
    ? (value as Tab)
    : "pending";
}

const hrefOf = (tab: Tab) =>
  tab === "pending" ? "/staff/approvals" : `/staff/approvals?tab=${tab}`;

function VersionRows({
  versions,
}: {
  readonly versions: readonly PolicyRow[];
}) {
  return versions.map((version) => {
    const state = statusOf(version);
    return (
      <ListRow
        key={version.id}
        href={`/staff/policies/${version.id}`}
        columns={4}
        sub
      >
        <Cell label="Policy type" strong>
          {version.type}
        </Cell>
        <Cell label="">{version.label}</Cell>
        <Cell label="Scope">{version.jurisdiction}</Cell>
        <Cell label="Effective">
          <Period from={version.effectiveFrom} until={version.effectiveUntil} />
        </Cell>
        <PillCell label="Status" tone={state.tone}>
          {state.label}
        </PillCell>
      </ListRow>
    );
  });
}

export default async function ApprovalsCenterPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly tab?: string | string[] }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/approvals");
  const { tab: tabValue } = await searchParams;
  const tab = tabOf(tabValue);
  const statuses: readonly PolicyStatus[] =
    tab === "diagnostics"
      ? ["draft", "internal_review", "counsel_review", "approved", "active"]
      : TABS[tab].statuses;
  const views = await Promise.all(
    (statuses.length === 0 ? ["draft" as const] : statuses).map(
      async (status) =>
        [
          status,
          await resolvePolicyWorkspace(STAFF_CONFIGURATION_SOURCES, "1", {
            type: undefined,
            scope: undefined,
            status,
          }),
        ] as const,
    ),
  );
  const refused = views.find(([, view]) => view.status !== "ready");
  if (refused !== undefined && refused[1].status !== "ready") {
    return refusalPage(refused[1], "/staff/approvals", "Approvals");
  }
  const ready = views.flatMap(([status, view]) =>
    view.status === "ready" ? [[status, view] as const] : [],
  );
  const first = ready[0][1];
  const versions = ready.flatMap(([, view]) => view.versions);
  const more = ready.some(([, view]) => view.pager.nextPage !== null);
  return (
    <StaffFrame
      title="Approvals"
      subtitle="Decisions waiting for you, what is approved now, and what came before."
      lead={
        <p>
          Every policy decision is a version that moves through review and
          approval. Open a version to review, approve or schedule it.
        </p>
      }
      local
    >
      {first.canChange ? null : (
        <Alert tone="warning" title="Policy changes are refused" role="status">
          The database environment is not recorded, or it does not match this
          deployment&apos;s settings. Versions can be read, but nothing can be
          approved or changed until that is resolved.
        </Alert>
      )}
      <TabLinks
        label="Approvals"
        links={TAB_KEYS.map((key) => ({
          href: hrefOf(key),
          label: TABS[key].label,
        }))}
        current={hrefOf(tab)}
      />
      {tab === "diagnostics" ? (
        <Panel id="approvals-diagnostics-title" title="Diagnostics">
          <KeyValues
            items={[
              ["Database environment", ENVIRONMENT_LABELS[first.environment]],
              [
                "Policy changes",
                first.canChange
                  ? "Accepted here"
                  : "Refused: the environment is not recorded or does not match",
              ],
              [
                "Development configuration",
                first.developmentAllowed
                  ? "Allowed on this development or staging database (never approved, never used in production)"
                  : "Not allowed here",
              ],
              ...ready.map(
                ([status, view]) =>
                  [
                    POLICY_STATUS_LABELS[status].label,
                    `${view.versions.length}${view.pager.nextPage === null ? "" : "+"} version${view.versions.length === 1 && view.pager.nextPage === null ? "" : "s"} you can read`,
                  ] as const,
              ),
              [
                "Every type and scope readable",
                first.policyTypesComplete && first.scopesComplete
                  ? "Yes"
                  : "Not every entry could be listed",
              ],
            ]}
          />
          <p className="st-itemd">
            <AppLink className="st-link" href="/staff/policies">
              Open every policy version
            </AppLink>
          </p>
        </Panel>
      ) : (
        <div className="st-pol-list">
          <ListBox
            label={`${TABS[tab].label}, newest first`}
            columns={COLUMNS}
            sub
          >
            {versions.length === 0 ? (
              <Empty title={TABS[tab].empty} />
            ) : (
              <VersionRows versions={versions} />
            )}
          </ListBox>
          {more ? (
            <p className="st-emd">
              Only the newest versions of each status are shown here.{" "}
              <AppLink className="st-link" href="/staff/policies">
                See every policy version
              </AppLink>
            </p>
          ) : null}
        </div>
      )}
    </StaffFrame>
  );
}
