// Marketplace analytics and provider health (DEV-001; the owner's decision to
// include basic marketplace analytics and provider health monitoring).
//
// Rendered on the server for every request. The step-up gate comes first
// (aal2); access then needs the global view_operations grant (the database
// decides again). Counts only, never a name, a message, a review text or a
// provider reference: the requests, consultations, payments and reviews of a
// 7, 30 or 90 day window, the live and paused attorneys and the provider
// health the operations summary and the provider settings already report.
// Hosted reachability checks are not database facts and are not made here.

import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import {
  ANALYTICS_DIMENSIONS,
  ANALYTICS_WINDOWS,
  PROVIDER_AREAS,
  resolveBusinessAnalytics,
  resolveMarketplaceAnalytics,
} from "../../../src/application/operations-workspace.ts";
import { OPERATIONS_WORKSPACE_SOURCES } from "../../../src/infrastructure/staff/operations-adapter.ts";
import {
  HOSTED_CHECKS_NOTE,
  PROVIDER_AREA_LABELS,
  PROVIDER_STATUS_LABELS,
} from "../../../src/presentation/operations-labels.ts";
import {
  Cell,
  ListBox,
  ListRow,
  Metric,
  Metrics,
  Panel,
  PanelGrid,
  PillCell,
} from "../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { refusalPage, StaffFrame } from "../frame.tsx";
import { BusinessSection } from "./business-section.tsx";

export const metadata: Metadata = {
  title: "Marketplace analytics",
  robots: { index: false, follow: false },
};

type Query = Readonly<Record<string, string | string[] | undefined>>;

const GROUPS: readonly { readonly metric: string; readonly title: string }[] = [
  { metric: "requests_by_path", title: "Requests by path" },
  { metric: "requests_by_state", title: "Requests by state" },
  { metric: "consultations", title: "Consultations by state" },
  { metric: "payments", title: "Payments by state" },
];

const humanize = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");

export default async function MarketplaceAnalyticsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Query>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/analytics", null, searchParams);
  const view = await resolveMarketplaceAnalytics(
    OPERATIONS_WORKSPACE_SOURCES,
    await searchParams,
  );
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/analytics", "Marketplace analytics");
  }
  const { analytics, summary, providers, days } = view;
  // The business figures are a second, independent read: when it is
  // unavailable the rest of the page still shows.
  const business = await resolveBusinessAnalytics(
    OPERATIONS_WORKSPACE_SOURCES,
    await searchParams,
  );
  const at = (metric: string, dimension: string) =>
    analytics[metric]?.[dimension] ?? 0;
  const requests = Object.values(analytics.requests_by_path).reduce(
    (a, b) => a + b,
    0,
  );
  const accepted = at("requests_by_state", "accepted");
  const completed = at("consultations", "completed");
  const ratingCount = at("reviews", "rating_count");
  const average =
    ratingCount === 0
      ? "—"
      : (at("reviews", "rating_sum") / ratingCount).toFixed(2);
  const jobs = summary.counts.jobs ?? [];
  const notifications = summary.counts.notifications ?? [];
  const failing = [
    ["Escalated jobs", jobs.find((c) => c.dimension === "escalated")?.value],
    [
      "Email notifications retrying",
      notifications.find((c) => c.dimension === "retrying")?.value,
    ],
    [
      "Email notifications failed for good",
      notifications.find((c) => c.dimension === "permanently_failed")?.value,
    ],
  ] as const;
  return (
    <StaffFrame
      title="Analytics"
      subtitle={`Marketplace counts for the last ${days} days, from the database at the moment this page was loaded.`}
      lead={
        <p>
          Counts only: no client, attorney, message or review text is shown.
          Choose a window:{" "}
          {ANALYTICS_WINDOWS.map((window, index) => (
            <span key={window}>
              {index === 0 ? "" : " · "}
              {window === days ? (
                <strong>{window} days</strong>
              ) : (
                <Link href={`/staff/analytics?days=${window}`}>
                  {window} days
                </Link>
              )}
            </span>
          ))}
        </p>
      }
    >
      {business.status === "ready" ? (
        <BusinessSection
          analytics={business.analytics}
          filters={{
            days: business.days,
            jurisdictionId: business.jurisdictionId,
            path: business.path,
          }}
        />
      ) : (
        <p role="status">
          The business figures aren&apos;t available right now. Reload to try
          again.
        </p>
      )}
      <h2 className="st-h2">Marketplace counts</h2>
      <Metrics label="At a glance" count={4}>
        <Metric
          label="Requests"
          value={requests}
          note={`${accepted} accepted`}
        />
        <Metric
          label="Completed consultations"
          value={completed}
          note={`${at("consultations", "no_show")} no-show, ${at("consultations", "technical_failure")} technical failure`}
        />
        <Metric
          label="Average rating"
          value={average}
          note={`${ratingCount} published ${ratingCount === 1 ? "review" : "reviews"}`}
        />
        <Metric
          label="New clients"
          value={at("clients_new", "new")}
          note={`${at("saved_attorneys", "saved")} attorneys saved`}
        />
      </Metrics>
      <PanelGrid>
        {GROUPS.map(({ metric, title }) => (
          <Panel
            key={metric}
            id={`analytics-${metric}-title`}
            title={title}
            place="s6"
          >
            <table className="st-cov" id={`analytics-${metric}`}>
              <caption>{title}</caption>
              <thead>
                <tr>
                  <th scope="col">State</th>
                  <th scope="col" className="r">
                    Count
                  </th>
                </tr>
              </thead>
              <tbody>
                {ANALYTICS_DIMENSIONS[metric].map((dimension) => (
                  <tr key={dimension}>
                    <th scope="row">{humanize(dimension)}</th>
                    <td className="r num">{at(metric, dimension)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        ))}
        <Panel
          id="analytics-attorneys-title"
          title="Attorneys and reviews"
          place="s6"
        >
          <table className="st-cov" id="analytics-attorneys">
            <caption>Attorneys and reviews</caption>
            <thead>
              <tr>
                <th scope="col">Measure</th>
                <th scope="col" className="r">
                  Count
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Live listings</th>
                <td className="r num">{at("attorneys", "live")}</td>
              </tr>
              <tr>
                <th scope="row">Paused listings</th>
                <td className="r num">{at("attorneys", "paused")}</td>
              </tr>
              <tr>
                <th scope="row">Reviews awaiting moderation</th>
                <td className="r num">{at("reviews", "submitted")}</td>
              </tr>
              <tr>
                <th scope="row">Reviews published</th>
                <td className="r num">{at("reviews", "published")}</td>
              </tr>
              <tr>
                <th scope="row">Reviews rejected</th>
                <td className="r num">{at("reviews", "rejected")}</td>
              </tr>
            </tbody>
          </table>
        </Panel>
      </PanelGrid>
      <h2 className="st-h2">Provider health</h2>
      <ListBox
        label="Provider health"
        columns={["Area", "Settings"]}
      >
        {PROVIDER_AREAS.map((area) => {
          const label = PROVIDER_STATUS_LABELS[providers[area]];
          return (
            <ListRow key={area} columns={2}>
              <Cell label="Area" strong>
                {PROVIDER_AREA_LABELS[area]}
              </Cell>
              <PillCell label="Settings" tone={label.tone}>
                {label.label}
              </PillCell>
            </ListRow>
          );
        })}
      </ListBox>
      <ListBox label="Delivery failures" columns={["Measure", "Count"]}>
        {failing.map(([label, value]) => (
          <ListRow key={label} columns={2}>
            <Cell label="Measure" strong>
              {label}
            </Cell>
            <PillCell
              label="Count"
              tone={value === undefined || value === 0 ? "success" : "warning"}
            >
              {String(value ?? "—")}
            </PillCell>
          </ListRow>
        ))}
      </ListBox>
      <p>{HOSTED_CHECKS_NOTE}</p>
    </StaffFrame>
  );
}
