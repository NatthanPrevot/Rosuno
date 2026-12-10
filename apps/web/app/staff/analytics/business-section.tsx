// Business analytics for staff (DEV-001): period comparison, conversion,
// retention, marketplace activity, daily trends and, for a caller who holds
// the financial grant, financial performance per currency. Aggregates only.
// Money is never added across currencies: each currency has its own table.

import Link from "next/link";

import type {
  BusinessAnalytics,
  BusinessPath,
} from "../../../src/application/operations-workspace.ts";
import { ANALYTICS_WINDOWS } from "../../../src/application/operations-workspace.ts";
import { moneyText } from "../../../src/presentation/request-labels.ts";
import {
  Metric,
  Metrics,
  Panel,
  PanelGrid,
} from "../../../src/presentation/staff-workspace.tsx";
import { TrendChart } from "./trend-chart.tsx";

type Filters = Readonly<{
  days: number;
  jurisdictionId: string | null;
  path: BusinessPath | null;
}>;

export function analyticsHref(filters: Filters): string {
  const query = new URLSearchParams();
  query.set("days", String(filters.days));
  if (filters.jurisdictionId !== null) {
    query.set("jurisdiction", filters.jurisdictionId);
  }
  if (filters.path !== null) {
    query.set("path", filters.path);
  }
  return `/staff/analytics?${query.toString()}`;
}

const percent = (part: number, whole: number): string =>
  whole === 0 ? "—" : `${((part / whole) * 100).toFixed(1)}%`;

// The change against the previous period of equal length.
function change(
  current: number,
  previous: number,
  days: number,
  show: (value: number) => string = String,
): string {
  if (previous === 0) {
    return current === 0
      ? `No activity in either period`
      : `${show(current)} more than the previous ${days} days (none then)`;
  }
  const delta = ((current - previous) / previous) * 100;
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toFixed(0)}% vs ${show(previous)} in the previous ${days} days`;
}

function money(minor: number, currency: string): string {
  try {
    return moneyText(minor, currency);
  } catch {
    return `${minor} ${currency}`;
  }
}

function FilterLinks({
  label,
  items,
}: {
  readonly label: string;
  readonly items: readonly {
    readonly key: string;
    readonly text: string;
    readonly href: string;
    readonly current: boolean;
  }[];
}) {
  return (
    <p className="st-filters" aria-label={label}>
      <span>{label}:</span>
      {items.map((item) =>
        item.current ? (
          <strong key={item.key} aria-current="true">
            {item.text}
          </strong>
        ) : (
          <Link key={item.key} href={item.href}>
            {item.text}
          </Link>
        ),
      )}
    </p>
  );
}

export function BusinessSection({
  analytics,
  filters,
}: {
  readonly analytics: BusinessAnalytics;
  readonly filters: Filters;
}) {
  const { days } = filters;
  const at = (section: string, period: "current" | "previous", key: string) =>
    analytics.sections[section]?.[period][key] ?? 0;
  const total = at("requests", "current", "total");
  const totalBefore = at("requests", "previous", "total");
  const accepted = at("requests", "current", "accepted");
  const acceptedBefore = at("requests", "previous", "accepted");
  const completed = at("funnel", "current", "completed");
  const completedBefore = at("funnel", "previous", "completed");
  const clients = at("retention", "current", "clients");
  const returning = at("retention", "current", "returning");
  const clientsBefore = at("retention", "previous", "clients");
  const returningBefore = at("retention", "previous", "returning");
  const jurisdictionName =
    filters.jurisdictionId === null
      ? "All jurisdictions"
      : (analytics.jurisdictionOptions.find(
          (option) => option.id === filters.jurisdictionId,
        )?.name ?? "A jurisdiction");
  const funnel = ["requested", "authorized", "accepted", "completed"] as const;
  const FUNNEL_LABELS = {
    requested: "Requested",
    authorized: "Payment authorized",
    accepted: "Accepted by an attorney",
    completed: "Consultation completed",
  } as const;
  const requestRows = [
    ["total", "Requests created"],
    ["accepted", "Accepted"],
    ["declined", "Declined"],
    ["expired", "Expired"],
    ["cancelled", "Cancelled"],
  ] as const;
  const rangeLabel = `the last ${days} days`;
  return (
    <>
      <h2 className="st-h2">Business performance</h2>
      <FilterLinks
        label="Window"
        items={ANALYTICS_WINDOWS.map((window) => ({
          key: String(window),
          text: `${window} days`,
          href: analyticsHref({ ...filters, days: window }),
          current: window === days,
        }))}
      />
      <FilterLinks
        label="Path"
        items={[
          { key: "all", text: "Both", value: null },
          { key: "instant", text: "Talk Now", value: "instant" as const },
          { key: "scheduled", text: "Scheduled", value: "scheduled" as const },
        ].map((item) => ({
          key: item.key,
          text: item.text,
          href: analyticsHref({ ...filters, path: item.value }),
          current: item.value === filters.path,
        }))}
      />
      {analytics.jurisdictionOptions.length === 0 ? null : (
        <details className="st-filters">
          <summary>Jurisdiction: {jurisdictionName}</summary>
          <ul>
            <li>
              {filters.jurisdictionId === null ? (
                <strong>All jurisdictions</strong>
              ) : (
                <Link
                  href={analyticsHref({ ...filters, jurisdictionId: null })}
                >
                  All jurisdictions
                </Link>
              )}
            </li>
            {analytics.jurisdictionOptions.map((option) => (
              <li key={option.id}>
                {option.id === filters.jurisdictionId ? (
                  <strong>{option.name}</strong>
                ) : (
                  <Link
                    href={analyticsHref({
                      ...filters,
                      jurisdictionId: option.id,
                    })}
                  >
                    {option.name}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      <Metrics label="Period comparison" count={4}>
        <Metric
          label="Requests"
          value={total}
          note={change(total, totalBefore, days)}
        />
        <Metric
          label="Acceptance rate"
          value={percent(accepted, total)}
          note={`${accepted} accepted · ${change(accepted, acceptedBefore, days)}`}
        />
        <Metric
          label="Completed consultations"
          value={completed}
          note={change(completed, completedBefore, days)}
        />
        <Metric
          label="Returning clients"
          value={percent(returning, clients)}
          note={`${returning} of ${clients} · previous ${percent(returningBefore, clientsBefore)}`}
        />
      </Metrics>
      <PanelGrid>
        <Panel
          id="analytics-trend-requests-title"
          title="Requests per day"
          place="s6"
        >
          <TrendChart
            label={`Requests per day over ${rangeLabel}`}
            unit="requests"
            points={analytics.requestsTrend}
          />
        </Panel>
        <Panel
          id="analytics-trend-completed-title"
          title="Completed consultations per day"
          place="s6"
        >
          <TrendChart
            label={`Completed consultations per day over ${rangeLabel}`}
            unit="consultations"
            points={analytics.completedTrend}
          />
        </Panel>
        <Panel id="analytics-funnel-title" title="Conversion funnel" place="s6">
          <table className="st-cov" id="analytics-funnel">
            <caption>
              Requests created in {rangeLabel}, and how far they went
            </caption>
            <thead>
              <tr>
                <th scope="col">Step</th>
                <th scope="col" className="r">
                  Count
                </th>
                <th scope="col" className="r">
                  Of requested
                </th>
                <th scope="col" className="r">
                  Previous period
                </th>
              </tr>
            </thead>
            <tbody>
              {funnel.map((step) => (
                <tr key={step}>
                  <th scope="row">{FUNNEL_LABELS[step]}</th>
                  <td className="r num">{at("funnel", "current", step)}</td>
                  <td className="r num">
                    {percent(
                      at("funnel", "current", step),
                      at("funnel", "current", "requested"),
                    )}
                  </td>
                  <td className="r num">
                    {percent(
                      at("funnel", "previous", step),
                      at("funnel", "previous", "requested"),
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
        <Panel
          id="analytics-outcomes-title"
          title="Request outcomes"
          place="s6"
        >
          <table className="st-cov" id="analytics-outcomes">
            <caption>Request outcomes against the previous period</caption>
            <thead>
              <tr>
                <th scope="col">Outcome</th>
                <th scope="col" className="r">
                  This period
                </th>
                <th scope="col" className="r">
                  Previous
                </th>
              </tr>
            </thead>
            <tbody>
              {requestRows.map(([key, text]) => (
                <tr key={key}>
                  <th scope="row">{text}</th>
                  <td className="r num">{at("requests", "current", key)}</td>
                  <td className="r num">{at("requests", "previous", key)}</td>
                </tr>
              ))}
              <tr>
                <th scope="row">Attorneys who accepted</th>
                <td className="r num">
                  {at("attorneys", "current", "accepting")}
                </td>
                <td className="r num">
                  {at("attorneys", "previous", "accepting")}
                </td>
              </tr>
              <tr>
                <th scope="row">Clients who requested</th>
                <td className="r num">{clients}</td>
                <td className="r num">{clientsBefore}</td>
              </tr>
            </tbody>
          </table>
        </Panel>
        {analytics.byJurisdiction.length === 0 ? null : (
          <Panel
            id="analytics-jurisdictions-title"
            title="Requests by jurisdiction"
            place="s6"
          >
            <table className="st-cov" id="analytics-jurisdictions">
              <caption>Top jurisdictions by requests in {rangeLabel}</caption>
              <thead>
                <tr>
                  <th scope="col">Jurisdiction</th>
                  <th scope="col" className="r">
                    Requests
                  </th>
                </tr>
              </thead>
              <tbody>
                {analytics.byJurisdiction.map((row) => (
                  <tr key={row.id}>
                    <th scope="row">{row.name}</th>
                    <td className="r num">{row.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        )}
      </PanelGrid>
      {analytics.finance === null ? null : (
        <>
          <h2 className="st-h2">Financial performance</h2>
          <p>
            Gross volume is what clients paid, not Rosuno&apos;s revenue: it
            includes the attorneys&apos; share. Platform fees are counted when a
            payment is captured and are not final revenue until the consultation
            is complete and any refund is settled. Amounts are never added
            across currencies ({rangeLabel}).
          </p>
          <PanelGrid>
            {Object.entries(analytics.finance)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([currency, figures]) => {
                const captured = figures.current.captured ?? 0;
                const capturedBefore = figures.previous.captured ?? 0;
                const fee = figures.current.platform_fee ?? 0;
                const refunded = figures.current.refunded ?? 0;
                // The database's payment count reads 1 for a period with no
                // capture at all (its sum counts the empty side of an outer
                // join); a captured payment is always above zero, so no
                // captured amount means no payment.
                const payments =
                  captured === 0 ? 0 : (figures.current.payments ?? 0);
                const paymentsBefore =
                  capturedBefore === 0 ? 0 : (figures.previous.payments ?? 0);
                return (
                  <Panel
                    key={currency}
                    id={`analytics-finance-${currency}-title`}
                    title={`Captured payments (${currency})`}
                    place="s6"
                  >
                    <table
                      className="st-cov"
                      id={`analytics-finance-${currency}`}
                    >
                      <caption>Financial performance in {currency}</caption>
                      <thead>
                        <tr>
                          <th scope="col">Measure</th>
                          <th scope="col" className="r">
                            This period
                          </th>
                          <th scope="col" className="r">
                            Previous
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <th scope="row">
                            Gross volume (client payments captured)
                          </th>
                          <td className="r num">{money(captured, currency)}</td>
                          <td className="r num">
                            {money(capturedBefore, currency)}
                          </td>
                        </tr>
                        <tr>
                          <th scope="row">
                            Rosuno platform fees on those payments
                          </th>
                          <td className="r num">{money(fee, currency)}</td>
                          <td className="r num">
                            {money(
                              figures.previous.platform_fee ?? 0,
                              currency,
                            )}
                          </td>
                        </tr>
                        <tr>
                          <th scope="row">Refunded</th>
                          <td className="r num">{money(refunded, currency)}</td>
                          <td className="r num">
                            {money(figures.previous.refunded ?? 0, currency)}
                          </td>
                        </tr>
                        <tr>
                          <th scope="row">Volume after refunds</th>
                          <td className="r num">
                            {money(captured - refunded, currency)}
                          </td>
                          <td className="r num">
                            {money(
                              capturedBefore - (figures.previous.refunded ?? 0),
                              currency,
                            )}
                          </td>
                        </tr>
                        <tr>
                          <th scope="row">Captured payments</th>
                          <td className="r num">{payments}</td>
                          <td className="r num">{paymentsBefore}</td>
                        </tr>
                        <tr>
                          <th scope="row">Average per payment</th>
                          <td className="r num">
                            {payments === 0
                              ? "—"
                              : money(
                                  Math.round(captured / payments),
                                  currency,
                                )}
                          </td>
                          <td className="r num">
                            {paymentsBefore === 0
                              ? "—"
                              : money(
                                  Math.round(capturedBefore / paymentsBefore),
                                  currency,
                                )}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                    <p>
                      {change(captured, capturedBefore, days, (value) =>
                        money(value, currency),
                      )}
                    </p>
                    <TrendChart
                      label={`Captured per day in ${currency} over ${rangeLabel}`}
                      unit={currency}
                      points={figures.trend}
                      currency={currency}
                    />
                  </Panel>
                );
              })}
          </PanelGrid>
        </>
      )}
    </>
  );
}
