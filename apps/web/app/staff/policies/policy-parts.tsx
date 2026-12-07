// The policy pages' shared pieces (DEV-001 release 4, pass 15b; UX plan
// packages 4 and 8; HOSTED-UX-AUDIT S3 and S4): a version's effective
// period in the viewer's own time, its settings in plain words, the
// field-by-field difference against the version it supersedes, and the
// other versions of the same policy.
//
// Presentation only, rendered on the server from what the page's own use
// case answered (resolvePolicyVersion or resolvePolicyWorkspace). It reads
// nothing and decides nothing; every line comes from the stored values and
// the settings descriptor's labels (policy-parameter-summary.ts).

import type {
  PolicyCatalogArea,
  PolicyRow,
} from "../../../src/application/staff-configuration.ts";
import { AppLink } from "../../../src/presentation/app-link.tsx";
import { DEVELOPMENT_TEST_POLICY } from "../../../src/presentation/development-test-policy.ts";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import {
  parameterDiff,
  parameterSummary,
} from "../../../src/presentation/policy-parameter-summary.ts";
import { POLICY_STATUS_LABELS } from "../../../src/presentation/staff-configuration-labels.ts";
import { ItemList, ItemRow } from "../../../src/presentation/staff-record.tsx";
import {
  Empty,
  KeyValues,
  Note,
  Pill,
} from "../../../src/presentation/staff-workspace.tsx";

// "From Tue, Nov 27, 2026, 6:30 AM EST, no end" in the viewer's own time.
export function Period({
  from,
  until,
}: {
  readonly from: string | null;
  readonly until: string | null;
}) {
  if (from === null) {
    return until === null ? (
      <>No effective start yet</>
    ) : (
      <>
        {"No start yet, until "}
        <LocalTime at={until} />
      </>
    );
  }
  return (
    <>
      {"From "}
      <LocalTime at={from} />
      {until === null ? (
        ", no end"
      ) : (
        <>
          {" until "}
          <LocalTime at={until} />
        </>
      )}
    </>
  );
}

export function statusOf(row: PolicyRow) {
  return row.developmentOnly
    ? // DEV-001 release 6 (pass 18e; owner decision #53): a development test
      // version is never a regulatory requirement.
      { tone: "warning" as const, label: DEVELOPMENT_TEST_POLICY }
    : POLICY_STATUS_LABELS[row.status];
}

function namesOf(
  areas: readonly PolicyCatalogArea[] | null,
): Readonly<Record<string, string>> {
  const names: Record<string, string> = {};
  for (const area of areas ?? []) {
    names[area.code] = area.name;
  }
  return names;
}

// The settings of one version in words, and whether they would pass the
// database's approval check (the mirror's reading; the database decides).
export function SettingsSummary({
  typeCode,
  jurisdictionScoped,
  parameters,
  areas,
  developmentOnly = false,
}: {
  readonly typeCode: string;
  readonly jurisdictionScoped: boolean;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly areas: readonly PolicyCatalogArea[] | null;
  // DEV-001 release 6 pass 18e: a development test policy is never approved,
  // so its settings are never said to be ready for approval.
  readonly developmentOnly?: boolean;
}) {
  const summary = parameterSummary(
    typeCode,
    jurisdictionScoped,
    parameters,
    namesOf(areas),
  );
  if (!summary.defined) {
    return (
      <>
        <p className="st-emd">
          Settings not defined yet: the database checks no settings for this
          policy type.
        </p>
        {summary.other.length === 0 ? (
          <p className="st-emd">This version holds no settings.</p>
        ) : (
          <p className="st-emd">
            {`This version holds ${summary.other.length} ${
              summary.other.length === 1 ? "setting" : "settings"
            } kept as entered (see Technical details).`}
          </p>
        )}
      </>
    );
  }
  return (
    <>
      <KeyValues
        items={summary.rows.map((row) => [row.label, row.value] as const)}
      />
      {summary.other.length === 0 ? null : (
        <Note>
          {`Other settings kept as entered: ${summary.other.join(", ")}.`}
        </Note>
      )}
      {summary.problems.length === 0 && developmentOnly ? (
        <p className="st-pe-ready">
          These settings pass the checks the database runs on a policy&rsquo;s
          settings. A development test policy is never approved.
        </p>
      ) : summary.problems.length === 0 ? (
        <p className="st-pe-ready">
          Ready for approval: these settings pass the checks the database runs
          at approval (it checks them again then).
        </p>
      ) : (
        <details className="st-pe-notready" open>
          <summary>{`${developmentOnly ? "Settings to check" : "Not ready for approval"}: ${summary.problems.length} ${
            summary.problems.length === 1 ? "setting" : "settings"
          } to complete or fix`}</summary>
          <ul>
            {summary.problems.map((problem, index) => (
              <li key={index}>{problem.message}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

// What changed against the version this one supersedes.
export function SettingsDiff({
  typeCode,
  jurisdictionScoped,
  before,
  after,
  areas,
}: {
  readonly typeCode: string;
  readonly jurisdictionScoped: boolean;
  readonly before: Readonly<Record<string, unknown>>;
  readonly after: Readonly<Record<string, unknown>>;
  readonly areas: readonly PolicyCatalogArea[] | null;
}) {
  const rows = parameterDiff(
    typeCode,
    jurisdictionScoped,
    before,
    after,
    namesOf(areas),
  );
  if (rows.length === 0) {
    return <p className="st-emd">No setting changed.</p>;
  }
  return (
    <div className="st-pol-diff" role="table" aria-label="Changed settings">
      <div className="st-pol-diffrow head" role="row">
        <span role="columnheader">Setting</span>
        <span role="columnheader">Before</span>
        <span role="columnheader">Now</span>
      </div>
      {rows.map((row, index) => (
        <div className="st-pol-diffrow" role="row" key={index}>
          <span role="cell" className="k">
            {row.label}
          </span>
          <span role="cell" className="was">
            {row.before}
          </span>
          <span role="cell" className="now">
            {row.after}
          </span>
        </div>
      ))}
    </div>
  );
}

// The versions of one policy, newest first, this one marked.
export function PolicyHistory({
  current,
  history,
  complete,
}: {
  readonly current: string;
  readonly history: readonly PolicyRow[] | null;
  readonly complete: boolean;
}) {
  if (history === null) {
    return (
      <Empty
        title="The other versions could not be shown right now."
        note="Please try again later."
        small
      />
    );
  }
  return (
    <>
      <ItemList label="Versions of this policy">
        {history.map((row) => {
          const status = statusOf(row);
          return (
            <ItemRow
              key={row.id}
              title={
                row.id === current ? (
                  <span>
                    {row.label}
                    <span className="st-pol-this"> · this version</span>
                  </span>
                ) : (
                  <AppLink
                    className="st-link"
                    href={`/staff/policies/${row.id}`}
                  >
                    {row.label}
                  </AppLink>
                )
              }
              status={{ tone: status.tone, label: status.label }}
              detail={
                <Period from={row.effectiveFrom} until={row.effectiveUntil} />
              }
            />
          );
        })}
      </ItemList>
      {complete ? null : (
        <p className="st-emd">Older versions are kept but not listed here.</p>
      )}
    </>
  );
}

export function StatusPill({ row }: { readonly row: PolicyRow }) {
  const status = statusOf(row);
  return <Pill tone={status.tone}>{status.label}</Pill>;
}
