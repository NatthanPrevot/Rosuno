// The attorney application's progress in the owner's UI/UX design (DEV-001;
// UIUX-HANDOFF-P2 build_p8, Apply.dc.html, application status): the six-step
// lifecycle line (the application, its review, the outcome, then the
// verification, setup and readiness that are tracked separately) and the
// staff requests for more information, inside the attorney workspace frame.
//
// Presentation only: caller-supplied steps and messages. It reads nothing and
// decides nothing; the application status page derives the steps from the
// account's recorded standing. No step here establishes verification,
// eligibility or bookability, and nothing writes an inline style.

import type { ReactNode } from "react";

export type TimelineState = "done" | "cur" | "warn" | "stop" | "next";

export type TimelineStep = {
  readonly title: string;
  readonly detail: string;
  readonly state: TimelineState;
};

const MARKS: Readonly<Record<TimelineState, string | null>> = {
  done: "✓",
  cur: null,
  warn: "!",
  stop: "×",
  next: null,
};

export function ApplicationTimeline({
  steps,
}: {
  readonly steps: readonly TimelineStep[];
}) {
  return (
    <ol className="aw-life" aria-label="Application progress">
      {steps.map((step, index) => (
        <li
          key={step.title}
          className={step.state === "next" ? undefined : step.state}
          aria-current={step.state === "cur" ? "step" : undefined}
        >
          <span className="ln" aria-hidden="true"></span>
          <span className="sn" aria-hidden="true">
            {MARKS[step.state] ?? index + 1}
          </span>
          <span className="aw-life__t">
            <span className="sm b">{step.title}</span>
            <span className="xs subtle">{step.detail}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

// The design's "We need more information" panel: each staff request,
// newest first, exactly as written for the applicant, with its time in UTC.
export function InformationRequests({
  requests,
  when,
  children,
}: {
  readonly requests: readonly {
    readonly requestedAt: string;
    readonly message: string;
  }[];
  readonly when: (timestamp: string) => string;
  readonly children?: ReactNode;
}) {
  return (
    <section className="aw-info" aria-labelledby="aw-info-title">
      <h2 className="sm b" id="aw-info-title">
        We need more information
      </h2>
      <p className="xs subtle">
        Rosuno&apos;s review staff asked for the following. Your review
        continues once you update your application and submit it again.{" "}
        <span className="ph">[request wording — per review policy]</span>
      </p>
      <ul className="aw-info__list">
        {requests.map((request) => (
          <li key={`${request.requestedAt}-${request.message}`}>
            <span className="xs subtle">{when(request.requestedAt)}</span>
            <span className="sm">{request.message}</span>
          </li>
        ))}
      </ul>
      {children}
    </section>
  );
}
