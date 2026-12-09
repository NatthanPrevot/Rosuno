// The platform operational defaults, said in plain words (DEV-001 platform
// operational defaults): which platform-wide scheduling version applies, and,
// for each jurisdiction, whether it follows that default or has its own
// complete version and whether consultations are ready there. Reads only;
// every change is still made through the policy version forms.

import type { PlatformDefaultsView } from "../../../src/application/staff-catalogs.ts";
import {
  Alert,
  AppLink,
  Disclosure,
} from "../../../src/presentation/design-system.tsx";
import {
  Cell,
  ListBox,
  ListRow,
  Panel,
  PillCell,
} from "../../../src/presentation/staff-workspace.tsx";
import { Period } from "./policy-parts.tsx";

type Ready = Extract<PlatformDefaultsView, { readonly status: "ready" }>;

const COLUMNS = [
  "Jurisdiction",
  "Operational settings",
  "Consultations",
] as const;

function JurisdictionList({ rows }: { readonly rows: Ready["jurisdictions"] }) {
  return (
    <ListBox
      label="Jurisdictions and their operational settings"
      columns={COLUMNS}
    >
      {rows.map((j) => (
        <ListRow key={j.id} href={`/staff/jurisdictions/${j.id}`} columns={3}>
          <Cell label="Jurisdiction" strong>
            {j.name}
          </Cell>
          <PillCell
            label="Operational settings"
            tone={
              j.hasSelection
                ? j.inherited
                  ? "information"
                  : "neutral"
                : "warning"
            }
          >
            {j.hasSelection
              ? j.inherited
                ? "Follows the platform default"
                : "Own version"
              : "Nothing selected"}
          </PillCell>
          <PillCell
            label="Consultations"
            tone={j.timingReady ? "success" : "warning"}
          >
            {j.timingReady ? "Ready" : "Not ready"}
          </PillCell>
        </ListRow>
      ))}
    </ListBox>
  );
}

export function PlatformDefaultsPanel({ view }: { readonly view: Ready }) {
  const current = view.defaults.find((version) => version.inEffect) ?? null;
  const needsLook = (j: Ready["jurisdictions"][number]) =>
    !j.inherited || !j.timingReady;
  const attention = view.jurisdictions.filter(needsLook);
  const rest = view.jurisdictions.filter((j) => !needsLook(j));
  const inheriting = view.jurisdictions.filter((j) => j.inherited).length;
  const ready = view.jurisdictions.filter((j) => j.timingReady).length;
  return (
    <Panel
      id="platform-defaults-title"
      title="Platform operational defaults"
      meta={
        view.jurisdictions.length === 0
          ? undefined
          : `${ready} of ${view.jurisdictions.length} ready · ${inheriting} follow the default`
      }
    >
      <p className="st-emd">
        Timers, windows and response settings are set once for the platform. A
        jurisdiction follows them unless it has its own complete scheduling
        version; ending that version returns it to the default. Licensing, money
        terms and regulatory wording are never inherited.
      </p>
      {current === null ? (
        <Alert
          tone="warning"
          title="No platform default is in effect"
          role="status"
        >
          Each jurisdiction needs its own complete scheduling version until a
          platform-wide one is in effect. Add one once, and every jurisdiction
          follows it.{" "}
          <AppLink href="/staff/policies?type=scheduling&scope=global">
            Add the platform default
          </AppLink>
        </Alert>
      ) : (
        <p className="st-emd">
          In effect:{" "}
          <AppLink href={`/staff/policies/${current.id}`}>
            {current.label}
          </AppLink>{" "}
          ·{" "}
          <Period from={current.effectiveFrom} until={current.effectiveUntil} />
        </p>
      )}
      {attention.length > 0 ? (
        <>
          <p className="st-emd">
            {`${attention.length} ${attention.length === 1 ? "jurisdiction needs" : "jurisdictions need"} a look: it has its own version, or consultations are not ready.`}
          </p>
          <JurisdictionList rows={attention} />
        </>
      ) : view.jurisdictions.length > 0 ? (
        <p className="st-emd">
          Every jurisdiction follows the default and is ready for consultations.
        </p>
      ) : null}
      {rest.length > 0 ? (
        <Disclosure
          summary={`${attention.length > 0 ? "Other" : "All"} ${rest.length} jurisdictions`}
        >
          <JurisdictionList rows={rest} />
        </Disclosure>
      ) : null}
    </Panel>
  );
}
