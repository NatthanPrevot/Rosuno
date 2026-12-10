"use client";

// A daily bar chart drawn whole from plain data (DEV-001): one series, one
// axis starting at zero, a text label for the peak and both ends, and a
// <title> per day for hover and assistive technology. The same numbers are in
// the table beside it, so the chart is never the only way to read them.

import { moneyText } from "../../../src/presentation/request-labels.ts";

const WIDTH = 640;
const HEIGHT = 160;
const LEFT = 36;
const RIGHT = 8;
const TOP = 12;
const BOTTOM = 22;

export type ChartPoint = Readonly<{ date: string; value: number }>;

export function TrendChart({
  label,
  unit,
  points,
  currency,
}: {
  readonly label: string;
  readonly unit: string;
  readonly points: readonly ChartPoint[];
  // Amounts in minor units of this currency; plain counts when absent. (Data,
  // not a function: this component is rendered from the server.)
  readonly currency?: string;
}) {
  const show = (value: number) =>
    currency === undefined ? String(value) : moneyText(value, currency);
  const peak = Math.max(1, ...points.map((p) => p.value));
  const plotW = WIDTH - LEFT - RIGHT;
  const plotH = HEIGHT - TOP - BOTTOM;
  const slot = points.length === 0 ? plotW : plotW / points.length;
  const barW = Math.max(2, Math.min(18, slot - 2));
  const total = points.reduce((n, p) => n + p.value, 0);
  const first = points[0]?.date ?? "";
  const last = points[points.length - 1]?.date ?? "";
  return (
    <figure className="st-chart">
      <svg
        className="st-chart-svg"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`${label}: ${show(total)} ${unit} from ${first} to ${last}, peak ${show(peak)} in a day`}
        preserveAspectRatio="xMidYMid meet"
      >
        <line
          className="st-chart-axis"
          x1={LEFT}
          x2={WIDTH - RIGHT}
          y1={TOP + plotH}
          y2={TOP + plotH}
        />
        <line
          className="st-chart-grid"
          x1={LEFT}
          x2={WIDTH - RIGHT}
          y1={TOP}
          y2={TOP}
        />
        <text
          className="st-chart-text"
          x={LEFT - 6}
          y={TOP + 4}
          textAnchor="end"
        >
          {show(peak)}
        </text>
        <text
          className="st-chart-text"
          x={LEFT - 6}
          y={TOP + plotH}
          textAnchor="end"
        >
          0
        </text>
        {points.map((point, index) => {
          const h = (point.value / peak) * plotH;
          const x = LEFT + index * slot + (slot - barW) / 2;
          return (
            <rect
              key={point.date}
              className="st-chart-bar"
              x={x}
              y={TOP + plotH - h}
              width={barW}
              height={h}
              rx={Math.min(3, barW / 2)}
            >
              <title>{`${point.date}: ${show(point.value)} ${unit}`}</title>
            </rect>
          );
        })}
        <text className="st-chart-text" x={LEFT} y={HEIGHT - 6}>
          {first}
        </text>
        <text
          className="st-chart-text"
          x={WIDTH - RIGHT}
          y={HEIGHT - 6}
          textAnchor="end"
        >
          {last}
        </text>
      </svg>
    </figure>
  );
}
