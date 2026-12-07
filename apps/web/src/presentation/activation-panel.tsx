// The account-preparation checklist and marketplace activation panel
// (DEV-001 release 6, pass 18a; the owner's directive of 2026-12-01 on the
// applicant workspace and decision register row 38, Go live). One component
// for the applicant workspace and the approved attorney's Overview.
//
// Presentation only: it draws the model checklistOf built from the page's
// own reads: the state in words, progress, public listing and booking
// readiness each on its own line, the activation action the page hands in
// (shown only when the model allows it), then the items grouped by who acts
// (From you with direct links, Waiting on Rosuno, Done, Not applicable).
// Nothing staff do is ever offered as an attorney task.

import type { ReactNode } from "react";

import {
  STATE_TEXT,
  type Checklist,
  type ChecklistItem,
} from "../application/activation-checklist.ts";
import { AppLink } from "./design-system.tsx";

const GROUPS = Object.freeze([
  ["you", "From you"],
  ["rosuno", "Waiting on Rosuno"],
  ["done", "Done"],
  ["na", "Not applicable"],
] as const);

const PILLS: Readonly<Record<ChecklistItem["group"], [string, string]>> =
  Object.freeze({
    you: ["pill pending", "To do"],
    rosuno: ["pill muted", "With Rosuno"],
    done: ["pill ok", "Done"],
    na: ["pill muted", "Not needed"],
  });

function Row({ entry }: { readonly entry: ChecklistItem }) {
  const [pill, label] = PILLS[entry.group];
  return (
    <li className="rz-act__row" data-group={entry.group}>
      <span className="rz-act__mark" aria-hidden="true">
        {entry.group === "done" ? "✓" : entry.group === "you" ? "" : "·"}
      </span>
      <span className="rz-act__t">
        <span className="sm l-fw600">
          {entry.title}
          {entry.group === "you" && !entry.required ? (
            <span className="tag rz-act__opt">Recommended</span>
          ) : null}
        </span>
        <span className="xs muted">{entry.detail}</span>
      </span>
      <span className="row rz-act__s">
        {entry.href === null || entry.action === null ? null : (
          <AppLink
            className={
              entry.group === "you" ? "btn btn-line btn-sm" : "link xs"
            }
            href={entry.href}
          >
            {entry.action}
          </AppLink>
        )}
        <span className={pill}>{label}</span>
      </span>
    </li>
  );
}

export function ActivationPanel({
  checklist,
  control = null,
  id = "activation",
}: {
  readonly checklist: Checklist;
  // The Go live (or Pause) form, when the model allows it.
  readonly control?: ReactNode;
  readonly id?: string;
}) {
  const text = STATE_TEXT[checklist.state];
  const percent =
    checklist.progress.total === 0
      ? 0
      : Math.round((checklist.progress.done / checklist.progress.total) * 100);
  const titleId = `${id}-title`;
  return (
    <section
      className="rz panel rz-act"
      id={id}
      aria-labelledby={titleId}
      data-state={checklist.state}
    >
      <div className="rz-act__head">
        <span className="rz-act__name">
          <span className="xs subtle">Marketplace activation</span>
          <h2 className="h4" id={titleId}>
            {text.title}
          </h2>
          <span className="sm muted">{text.body}</span>
        </span>
        <span className="rz-act__prog">
          <span className="xs subtle">{`${checklist.progress.done} of ${checklist.progress.total} done`}</span>
          <meter
            className="rz-act__meter"
            min={0}
            max={100}
            value={percent}
            aria-label="Progress"
          >
            {`${percent}%`}
          </meter>
        </span>
      </div>
      <dl className="rz-act__status">
        <div data-ok={String(checklist.listing.ok)}>
          <dt>Public listing</dt>
          <dd>{checklist.listing.text}</dd>
        </div>
        <div data-ok={String(checklist.booking.ok)}>
          <dt>Consultation booking</dt>
          <dd>{checklist.booking.text}</dd>
        </div>
      </dl>
      {control === null ? null : (
        <div className="rz-act__action">{control}</div>
      )}
      {GROUPS.map(([group, label]) => {
        const rows = checklist.items.filter((entry) => entry.group === group);
        if (rows.length === 0) {
          return null;
        }
        const list = (
          <ul className="rz-act__list" aria-label={label}>
            {rows.map((entry) => (
              <Row key={entry.key} entry={entry} />
            ))}
          </ul>
        );
        return group === "done" || group === "na" ? (
          <details className="rz-act__group" key={group}>
            <summary className="lbl">{`${label} · ${rows.length}`}</summary>
            {list}
          </details>
        ) : (
          <div className="rz-act__group" key={group}>
            <p className="lbl">{`${label} · ${rows.length}`}</p>
            {list}
          </div>
        );
      })}
    </section>
  );
}
