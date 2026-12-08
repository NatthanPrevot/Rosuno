// The design's request progress (DEV-001; UIUX-HANDOFF-P2 build_p8,
// Request.dc.html and SD-01/SD-02): the four-step stepper (Choose, Review,
// Attorney responds, Meet), the dated timeline of what Rosuno recorded, and
// the Talk Now waiting room's countdown ring.
//
// Presentation only: caller-supplied steps and instants. Every state and
// every instant comes from the server's own reads; times are shown in the
// viewer's time zone after hydration (UTC before). Nothing here keeps state,
// decides anything or writes an inline style: the ring takes one of a finite
// set of steps through a data attribute.

import type { ReactNode } from "react";

import { LocalTime } from "./local-time.tsx";

export type StepState = "done" | "cur" | "todo";

export function Stepper({
  steps,
}: {
  readonly steps: readonly {
    readonly label: string;
    readonly state: StepState;
  }[];
}) {
  return (
    <div className="stepper rz-stepper" role="list" aria-label="Progress">
      {steps.map((step, index) => (
        <span className="rz-stepper__item" key={step.label} role="listitem">
          {index === 0 ? null : <span className="ln" aria-hidden="true"></span>}
          <span
            className={
              step.state === "todo" ? "row l-g8" : `row l-g8 ${step.state}`
            }
            aria-current={step.state === "cur" ? "step" : undefined}
          >
            <span className="sn" aria-hidden="true">
              {step.state === "done" ? "✓" : String(index + 1)}
            </span>
            {step.label}
            {step.state === "done" ? (
              <span className="sr-only"> (done)</span>
            ) : null}
          </span>
        </span>
      ))}
    </div>
  );
}

export type TimelineItem = {
  readonly title: string;
  // The instant Rosuno recorded, or null for a step still to come.
  readonly at: string | null;
  readonly note?: ReactNode;
  // DEV-001 release 6 staging fixes (P3): a step that happened without a
  // recorded instant shown here (a cancelled Consultation), and a detail
  // after the instant ("was {day · time}" of a move).
  readonly done?: boolean;
  readonly detail?: ReactNode;
};

// What happened, oldest first; a step still to come is shown without a time.
export function Timeline({
  items,
}: {
  readonly items: readonly TimelineItem[];
}) {
  return (
    <ol className="rz-timeline" aria-label="What has happened">
      {items.map((item) => (
        <li
          className={
            item.at === null && item.done !== true
              ? "rz-timeline__item"
              : "rz-timeline__item done"
          }
          key={item.title}
        >
          <span className="rz-timeline__dot" aria-hidden="true">
            {item.at === null && item.done !== true ? "" : "✓"}
          </span>
          <span className="rz-timeline__text">
            <span className="sm b">{item.title}</span>
            <span className="xs subtle">
              {item.at === null ? (
                (item.note ?? "Not yet")
              ) : (
                <LocalTime at={item.at} style="day-time" />
              )}
              {item.detail === undefined ? null : <> · {item.detail}</>}
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}
