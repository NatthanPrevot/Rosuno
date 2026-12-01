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

import type {
  JurisdictionRow,
  JurisdictionView,
  LaunchView,
  PracticeAreaPresentation,
  PracticeAreaRow,
} from "../../src/application/staff-configuration.ts";
import type { Subcategory } from "../../src/application/practice-areas.ts";
import { AppLink } from "../../src/presentation/app-link.tsx";
import { humanizeCode } from "../../src/presentation/code-labels.ts";
import { LocalTime } from "../../src/presentation/local-time.tsx";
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
import {
  CreatePracticeAreaForm,
  CreateSubcategoryForm,
  PracticeAreaActivityForm,
  PresentationForm,
  SubcategoryChangeForm,
} from "./catalog/forms.tsx";
import {
  AddAllUsStatesForm,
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

const AREA_COLUMNS = [
  "Practice area",
  "Status",
  "Focus items",
  "Need approval",
  "Home page text",
] as const;

type Subcategories = Readonly<Record<string, readonly Subcategory[]>> | null;
type Presentations = Readonly<Record<string, PracticeAreaPresentation>> | null;

export function PracticeAreaTable({
  areas,
  subcategories,
  presentations,
  selected,
  hrefOf,
  firstPage,
}: {
  readonly areas: readonly PracticeAreaRow[];
  readonly subcategories: Subcategories;
  readonly presentations: Presentations;
  readonly selected: string | null;
  readonly hrefOf: (areaId: string) => string;
  readonly firstPage: boolean;
}) {
  return (
    <ListBox label="Practice areas" columns={AREA_COLUMNS}>
      {areas.length === 0 && firstPage ? (
        <Empty title="There are no practice areas yet." />
      ) : null}
      {areas.map((area) => {
        const subs = subcategories?.[area.id] ?? null;
        const text = presentations?.[area.id] ?? null;
        return (
          <ListRow
            key={area.id}
            href={hrefOf(area.id)}
            columns={5}
            selected={area.id === selected}
          >
            <Cell label="Practice area" strong>
              {area.name}
            </Cell>
            <PillCell label="Status" tone={area.active ? "success" : "neutral"}>
              {area.active ? "Active" : "Inactive"}
            </PillCell>
            <Cell label="Focus items">
              {subs === null ? "Not shown" : String(subs.length)}
            </Cell>
            <Cell label="Need approval">
              {subs === null
                ? "Not shown"
                : String(subs.filter((s) => s.approvalRequired).length)}
            </Cell>
            <Cell label="Home page text">
              {presentations === null
                ? "Not shown"
                : text === null ||
                    (text.summary === null && text.examples.length === 0)
                  ? "None yet"
                  : text.examples.length === 0
                    ? "Summary only"
                    : `Summary and ${text.examples.length} ${
                        text.examples.length === 1 ? "example" : "examples"
                      }`}
            </Cell>
          </ListRow>
        );
      })}
    </ListBox>
  );
}

export function PracticeAreaRecord({
  area,
  subcategories,
  presentation,
  presentationsReadable,
  closeHref,
}: {
  readonly area: PracticeAreaRow;
  // Null when the subcategories could not be read.
  readonly subcategories: readonly Subcategory[] | null;
  readonly presentation: PracticeAreaPresentation | null;
  readonly presentationsReadable: boolean;
  readonly closeHref: string;
}) {
  return (
    <RecordSide
      titleId="marketplace-area-title"
      title={area.name}
      sub="Practice area in the catalog"
      pills={[
        area.active
          ? { tone: "success", label: "Active" }
          : { tone: "neutral", label: "Inactive" },
      ]}
      closeHref={closeHref}
      closeLabel="Back to practice areas"
    >
      <Block title="In the catalog">
        <KeyValues
          items={[
            ["Status", area.active ? "Active" : "Inactive"],
            [
              "Focus items",
              subcategories === null
                ? "Could not be shown right now"
                : String(subcategories.length),
            ],
            ["Home page summary", presentation?.summary ?? "None yet"],
          ]}
        />
        <div className="st-links">
          <PracticeAreaActivityForm area={area.id} active={area.active} />
          <AppLink
            className="btn btn-quiet btn-sm"
            href="/staff/verification/practice-areas"
          >
            Requests for practice areas
          </AppLink>
        </div>
        <Note>
          Each attorney&apos;s request to offer a practice area is decided in
          Applications &amp; verification, per jurisdiction.
        </Note>
      </Block>
      <Block title="Focus items (subcategories)">
        {subcategories === null ? (
          <Empty
            title="Subcategories could not be shown right now."
            note="Please try again later."
            small
          />
        ) : subcategories.length === 0 ? (
          <p className="st-emd">No focus item yet.</p>
        ) : (
          <ItemList label={`Focus items of ${area.name}`}>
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
              </ItemRow>
            ))}
          </ItemList>
        )}
        {subcategories === null ? null : (
          <CreateSubcategoryForm area={area.id} />
        )}
      </Block>
      <Block title="Home page text">
        {presentationsReadable ? (
          <PresentationForm
            area={area.id}
            summary={presentation?.summary ?? null}
            examples={presentation?.examples ?? []}
            updatedAt={presentation?.updatedAt ?? null}
          />
        ) : (
          <Empty
            title="Home page text could not be shown right now."
            note="Please try again later."
            small
          />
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
    </RecordSide>
  );
}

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
      {/* DEV-001 release 6 (pass 17c1): every missing state at once. */}
      {canCreate ? (
        <Block title="All US states">
          <AddAllUsStatesForm />
        </Block>
      ) : null}
    </RecordSide>
  );
}
