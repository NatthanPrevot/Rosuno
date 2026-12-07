// The Marketplace's tables and record panels (DEV-001 release 4, pass 15a;
// the owner's design, Platform › Marketplace: "Practice areas" and
// "Jurisdictions" each a table on the left and the selected record in a
// panel on the right; HOSTED-UX-AUDIT 4.5 and S5).
//
// Presentation only, rendered on the server from what the page's own use
// cases answered (resolveCatalog, resolveJurisdictionList or
// resolveLaunchList, resolveJurisdiction and resolveLaunch); it reads
// nothing and decides nothing. Every form it holds is the existing one,
// posting to the existing action, which checks the caller's identity and
// capability again before the database decides. A section the caller's
// capability does not open says so in the design's "Not available yet"
// words instead of disappearing. Codes are shown only under "Technical
// details"; gate codes are shown by their own words (humanizeCode); dates
// are in the viewer's own time.
//
// DEV-001 release 6 (pass 18c): the launch pages still draw the jurisdiction
// table and record here; the jurisdiction directory, each jurisdiction's
// management page, the practice-area library and each area's page are in
// catalogs.tsx. The add panels (a territory or other jurisdiction, a new
// practice area) stay here.

import type {
  JurisdictionRow,
  JurisdictionView,
  LaunchView,
} from "../../src/application/staff-configuration.ts";
import { humanizeCode } from "../../src/presentation/code-labels.ts";
import { LocalTime } from "../../src/presentation/local-time.tsx";
import { RecordedNotice } from "../../src/presentation/recorded-notice.tsx";
import {
  LIFECYCLE_LABELS,
  lifecycleStepsOf,
  recordedStateLabel,
} from "../../src/presentation/staff-configuration-labels.ts";
import {
  ItemList,
  ItemRow,
  RecordSide,
  TechnicalDetails,
} from "../../src/presentation/staff-record.tsx";
import {
  Block,
  Cell,
  Empty,
  KeyValues,
  ListBox,
  ListRow,
  NotAvailableYet,
  Note,
  PillCell,
  Steps,
} from "../../src/presentation/staff-workspace.tsx";
import { CreatePracticeAreaForm } from "./catalog/forms.tsx";
import {
  CreateJurisdictionForm,
  LifecycleForm,
  ServiceAreaForm,
} from "./jurisdictions/forms.tsx";
import {
  DefineGateForm,
  EvaluationForm,
  GrantLaunchForm,
  RevokeLaunchForm,
} from "./launch/forms.tsx";

// ---------------------------------------------------------------------------
// Practice areas
// ---------------------------------------------------------------------------

// DEV-001 release 6 (pass 18c): the practice areas' table and record panel
// moved to the full-width library and each area's own page
// (app/staff/catalogs.tsx); the new practice area's panel stays here.
export function NewPracticeAreaPanel({
  closeHref,
}: {
  readonly closeHref: string;
}) {
  return (
    <RecordSide
      titleId="marketplace-new-area-title"
      title="New practice area"
      sub="Added to the catalog when you save it"
      closeHref={closeHref}
      closeLabel="Back to practice areas"
    >
      <Block>
        <CreatePracticeAreaForm />
      </Block>
    </RecordSide>
  );
}

// ---------------------------------------------------------------------------
// Jurisdictions
// ---------------------------------------------------------------------------

const JURISDICTION_COLUMNS = ["Jurisdiction", "Region type", "Status"] as const;

export function JurisdictionTable({
  jurisdictions,
  selected,
  hrefOf,
  firstPage,
}: {
  readonly jurisdictions: readonly JurisdictionRow[];
  readonly selected: string | null;
  readonly hrefOf: (jurisdictionId: string) => string;
  readonly firstPage: boolean;
}) {
  return (
    <ListBox label="Jurisdictions" columns={JURISDICTION_COLUMNS}>
      {jurisdictions.length === 0 && firstPage ? (
        <Empty title="There are no jurisdictions you can read yet." />
      ) : null}
      {jurisdictions.map((j) => (
        <ListRow
          key={j.id}
          href={hrefOf(j.id)}
          columns={3}
          selected={j.id === selected}
        >
          <Cell label="Jurisdiction" strong>
            {j.name}
          </Cell>
          <Cell label="Region type">{j.regionType}</Cell>
          <PillCell label="Status" tone={LIFECYCLE_LABELS[j.state].tone}>
            {LIFECYCLE_LABELS[j.state].label}
          </PillCell>
        </ListRow>
      ))}
    </ListBox>
  );
}

type Facts = Extract<JurisdictionView, { readonly status: "ready" }>;
type Launch = Extract<LaunchView, { readonly status: "ready" }>;

export function JurisdictionRecord({
  row,
  facts,
  launch,
  closeHref,
  closeLabel,
}: {
  readonly row: JurisdictionRow;
  // Null when the caller's capability does not open that part.
  readonly facts: Facts | null;
  readonly launch: Launch | null;
  readonly closeHref: string;
  readonly closeLabel: string;
}) {
  const state = row.state;
  return (
    <RecordSide
      titleId="marketplace-jurisdiction-title"
      title={row.name}
      sub={row.regionType}
      pills={[
        {
          tone: LIFECYCLE_LABELS[state].tone,
          label: LIFECYCLE_LABELS[state].label,
        },
      ]}
      closeHref={closeHref}
      closeLabel={closeLabel}
    >
      {/* DEV-001 release 6 staging fixes: a recorded lifecycle, service
          area, launch gate, evaluation or authorization change says so here,
          whichever folded form made it. */}
      <RecordedNotice />
      <Block title="Jurisdiction">
        <KeyValues
          items={[
            ["Name", row.name],
            ["Region type", row.regionType],
            ["Status", LIFECYCLE_LABELS[state].label],
            [
              "Regulatory mode",
              facts === null || facts.regulatoryModes === null
                ? "Not shown (needs the policy configuration permission)"
                : facts.regulatoryModes.length === 0
                  ? "None assigned"
                  : facts.regulatoryModes.join(", "),
            ],
          ]}
        />
        <Note>
          A jurisdiction goes live only when every required launch gate has
          passed and a launch is authorized; neither alone makes it live.
        </Note>
      </Block>
      <Block title="Lifecycle">
        <Steps label="Lifecycle" steps={lifecycleStepsOf(state)} />
        {facts === null ? (
          <NotAvailableYet
            what={["Change the lifecycle state"]}
            reason="you don't have permission to manage this jurisdiction's configuration."
          />
        ) : (
          <details className="st-tech st-act-details">
            <summary>Change the lifecycle state</summary>
            <div className="st-tech-body">
              <LifecycleForm
                jurisdiction={facts.jurisdiction.id}
                expectedUpdatedAt={facts.jurisdiction.updatedAt}
                targets={facts.targets}
              />
            </div>
          </details>
        )}
      </Block>
      <Block title="Launch conditions" id="launch">
        {launch === null ? (
          <NotAvailableYet
            what={["Launch gates", "Launch authorization"]}
            reason="you don't have permission to see this jurisdiction's launch."
          />
        ) : (
          <>
            <KeyValues
              items={[
                [
                  "Required gates passed",
                  `${launch.requiredPassed} of ${launch.requiredGates}`,
                ],
                [
                  "Launch authorization",
                  launch.hasActiveAuthorization ? "Active" : "None active",
                ],
              ]}
            />
            {launch.gates.length === 0 ? (
              <p className="st-emd">No launch gate is defined.</p>
            ) : (
              <ItemList label="Launch gates">
                {launch.gates.map((gate) => {
                  const latest = gate.evaluations[0];
                  const result =
                    latest === undefined
                      ? null
                      : recordedStateLabel(latest.status);
                  return (
                    <ItemRow
                      key={gate.id}
                      title={humanizeCode(gate.code)}
                      status={
                        result === null
                          ? { tone: "neutral", label: "Not evaluated" }
                          : result
                      }
                      detail={`${gate.required ? "Required" : "Not required"} for launch${
                        gate.description === null
                          ? ""
                          : ` · ${gate.description}`
                      }`}
                    >
                      {latest === undefined ? null : (
                        <p className="st-itemd">
                          {"Last evaluated "}
                          <LocalTime at={latest.evaluatedAt} style="day-time" />
                          {` by ${latest.by ?? "a staff member"}${
                            latest.reason === null ? "" : `: ${latest.reason}`
                          }`}
                        </p>
                      )}
                      {gate.evaluationsComplete ? null : (
                        <p className="st-itemd">
                          Older evaluations are kept but not shown here.
                        </p>
                      )}
                      {launch.canManageGates ? (
                        <details className="st-tech st-act-details">
                          <summary>Record an evaluation</summary>
                          <div className="st-tech-body">
                            <EvaluationForm gate={gate.id} />
                          </div>
                        </details>
                      ) : null}
                    </ItemRow>
                  );
                })}
              </ItemList>
            )}
            {launch.canManageGates ? (
              <details className="st-tech st-act-details">
                <summary>Define a launch gate</summary>
                <div className="st-tech-body">
                  <DefineGateForm jurisdiction={row.id} />
                </div>
              </details>
            ) : (
              <NotAvailableYet
                what={["Define a launch gate", "Record an evaluation"]}
                reason="you don't have permission to manage this jurisdiction's configuration."
              />
            )}
          </>
        )}
      </Block>
      {launch === null ? null : (
        <Block title="Launch authorizations">
          {launch.authorizations.length === 0 ? (
            <p className="st-emd">No launch authorization is recorded.</p>
          ) : (
            <ItemList label="Launch authorizations">
              {launch.authorizations.map((authorization) => (
                <ItemRow
                  key={authorization.id}
                  title={
                    <LocalTime
                      at={authorization.authorizedAt}
                      style="day-time"
                    />
                  }
                  status={
                    authorization.revokedAt === null
                      ? { tone: "success", label: "Active" }
                      : { tone: "neutral", label: "Revoked" }
                  }
                  detail={`By ${authorization.by}: ${authorization.reason}`}
                >
                  {launch.canAuthorize && authorization.revokedAt === null ? (
                    <details className="st-tech st-act-details">
                      <summary>Revoke launch authorization</summary>
                      <div className="st-tech-body">
                        <RevokeLaunchForm authorization={authorization.id} />
                      </div>
                    </details>
                  ) : null}
                </ItemRow>
              ))}
            </ItemList>
          )}
          {launch.canAuthorize ? (
            launch.hasActiveAuthorization ? null : (
              <details className="st-tech st-act-details">
                <summary>Grant launch authorization</summary>
                <div className="st-tech-body">
                  <GrantLaunchForm jurisdiction={row.id} />
                </div>
              </details>
            )
          ) : (
            <NotAvailableYet
              what={["Grant launch authorization"]}
              reason="you don't have the launch-authorization permission for this jurisdiction."
            />
          )}
        </Block>
      )}
      <Block title="Service areas">
        {facts === null ? (
          <NotAvailableYet
            what={["Add a service area"]}
            reason="you don't have permission to manage this jurisdiction's configuration."
          />
        ) : (
          <>
            {facts.serviceAreasComplete ? null : (
              <p className="st-emd">
                There are more service areas than this panel lists; only the
                first are shown.
              </p>
            )}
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
            <details className="st-tech st-act-details">
              <summary>Add a service area</summary>
              <div className="st-tech-body">
                <ServiceAreaForm jurisdiction={row.id} />
              </div>
            </details>
          </>
        )}
      </Block>
      <Block>
        <TechnicalDetails
          items={[
            ["Jurisdiction", row.id],
            ["Code", row.code],
            ["Lifecycle state", state],
            ...(launch?.gates ?? []).map(
              (gate) => [`Gate ${humanizeCode(gate.code)}`, gate.code] as const,
            ),
            ...(facts?.serviceAreas ?? []).map(
              (area) =>
                [
                  `${area.name}`,
                  `${area.code} · ${area.activeFrom}${
                    area.activeUntil === null ? "" : ` to ${area.activeUntil}`
                  }`,
                ] as const,
            ),
          ]}
        />
      </Block>
    </RecordSide>
  );
}

export function AddJurisdictionPanel({
  closeHref,
  canCreate,
}: {
  readonly closeHref: string;
  readonly canCreate: boolean;
}) {
  return (
    <RecordSide
      titleId="marketplace-add-jurisdiction-title"
      title="Add a jurisdiction"
      sub="Added when you save it, starting as not supported"
      closeHref={closeHref}
      closeLabel="Back to jurisdictions"
    >
      <Block>
        {canCreate ? (
          <CreateJurisdictionForm />
        ) : (
          <NotAvailableYet
            what={["Add a jurisdiction"]}
            reason="adding a jurisdiction needs the jurisdiction-configuration permission for all jurisdictions."
          />
        )}
      </Block>
      {/* DEV-001 release 6 (pass 18c): the 50 states and the District of
          Columbia are in the reference catalog from migration
          20261216010000; this form is for anything else (a territory). */}
    </RecordSide>
  );
}
