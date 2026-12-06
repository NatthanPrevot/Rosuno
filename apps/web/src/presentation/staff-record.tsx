// The staff list-and-record pattern (DEV-001 release 4, pass 15a; the
// owner's design, Staff.dc.html "list + slide-over detail" and
// HOSTED-UX-AUDIT 4.2 and 4.5): a list on the left and the selected record
// in a panel on the right, both rendered on the server from the page's own
// address, so a record is addressable, reloads as it was and works without
// script. At 1440 px and wider the panel docks beside the list (the design's
// st-grid has-det); narrower windows show it over the list, and a phone
// shows it full screen with a way back, as the design's own staff layer
// does.
//
// Presentation only, rendered from what the caller supplies. It reads
// nothing, holds no form and decides nothing; every action inside a panel is
// the page's own (its own use case and server action). No inline style: the
// layout is the design system's classes and this module's product classes.

import type { ReactNode } from "react";

import { AppLink } from "./app-link.tsx";
import type { Tone } from "./design-system.tsx";
import { Pill } from "./staff-workspace.tsx";

// The list and, when one is selected, the record beside it.
export function RecordSplit({
  list,
  record,
}: {
  readonly list: ReactNode;
  readonly record: ReactNode;
}) {
  return (
    <div
      className={
        record === null ? "st-grid st-split" : "st-grid st-split has-det"
      }
    >
      {list}
      {record}
    </div>
  );
}

// The record panel beside a list: its pills and reference, a close link
// back to the list (the scrim and the phone's back link close it too), the
// title and subtitle, the record's blocks, and an optional bar of actions
// kept at the panel's foot.
export function RecordSide({
  titleId,
  title,
  sub,
  pills = [],
  reference,
  closeHref,
  closeLabel,
  fullHref,
  footer,
  children,
}: {
  readonly titleId: string;
  readonly title: ReactNode;
  readonly sub?: ReactNode;
  readonly pills?: readonly {
    readonly tone: Tone;
    readonly label: ReactNode;
  }[];
  readonly reference?: ReactNode;
  // The list's own address without the record.
  readonly closeHref: string;
  readonly closeLabel: string;
  // DEV-001 release 6 pass 18e (RECONCILE 13-3): the record's own full page,
  // when it has one.
  readonly fullHref?: string;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <>
      <AppLink
        className="st-scrim"
        href={closeHref}
        aria-hidden="true"
        tabIndex={-1}
      ></AppLink>
      <section className="st-det st-det-side" aria-labelledby={titleId}>
        <AppLink className="st-link st-back st-dback" href={closeHref}>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m15 6-6 6 6 6" />
          </svg>
          {closeLabel}
        </AppLink>
        <div className="st-dh">
          <span className="st-dpills">
            {pills.map((pill, index) => (
              <Pill key={index} tone={pill.tone}>
                {pill.label}
              </Pill>
            ))}
          </span>
          <span className="grow"></span>
          {reference === undefined ? null : (
            <span className="st-dref">{reference}</span>
          )}
          <AppLink className="st-x" href={closeHref} aria-label={closeLabel}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </AppLink>
        </div>
        <h2 className="st-dt" id={titleId}>
          {title}
        </h2>
        {sub === undefined ? null : <p className="st-dsub">{sub}</p>}
        {fullHref === undefined ? null : (
          <p className="st-dsub">
            <AppLink className="st-link" href={fullHref}>
              Open the full record
            </AppLink>
          </p>
        )}
        {children}
        {footer === undefined ? null : footer}
      </section>
    </>
  );
}

// DEV-001 release 5, pass 16c (the owner's directive: the record is too long
// to work with): a compact index of the record's sections, each a link to
// its anchor, kept in view while the record scrolls on a wide screen (CSS
// position: sticky) and a row of chips that scrolls sideways on a phone; and
// one line saying what is waiting on staff. Presentation only: links to the
// record's own anchors and words the page supplies.
export function RecordIndex({
  label,
  entries,
}: {
  readonly label: string;
  readonly entries: readonly {
    readonly href: string;
    readonly label: string;
  }[];
}) {
  return (
    <nav className="st-rindex" aria-label={label}>
      <ul>
        {entries.map((entry) => (
          <li key={entry.href}>
            <AppLink href={entry.href}>{entry.label}</AppLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function WaitingOnStaff({
  items,
  none,
}: {
  readonly items: readonly string[];
  // What the line says when nothing is waiting on staff.
  readonly none: string;
}) {
  return (
    <p className="st-waiton" data-waiting={items.length > 0 ? "yes" : "no"}>
      <b>Waiting on staff:</b> {items.length === 0 ? none : items.join(" · ")}
    </p>
  );
}

// The design's collapsed "Technical details": the exact values a record
// keeps (ids, digests, raw source values, exact UTC instants) for the rare
// case staff need them, never in the record's own words.
export function TechnicalDetails({
  items,
  children,
}: {
  readonly items?: readonly (readonly [ReactNode, ReactNode])[];
  readonly children?: ReactNode;
}) {
  return (
    <details className="st-tech">
      <summary>Technical details</summary>
      <div className="st-tech-body">
        {items === undefined || items.length === 0 ? null : (
          <dl className="st-kv st-kv-tech">
            {items.map(([term, value], index) => (
              <div key={index}>
                <dt>{term}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {children}
      </div>
    </details>
  );
}

// One action of a record's decision bar: offered (its own control, a link
// or a confirming form the page supplies) or not offered, with the reason
// read out by assistive technology through aria-describedby.
export type DecisionAction = {
  readonly key: string;
  readonly label: string;
  readonly offered: ReactNode | null;
  readonly reason: string | null;
};

// The design's sticky bar of a record's decisions, kept at the foot of the
// panel. A decision that is not available is a disabled control that says
// why.
export function DecisionBar({
  id,
  label,
  actions,
  notice = null,
}: {
  readonly id: string;
  readonly label: string;
  readonly actions: readonly DecisionAction[];
  // DEV-001 release 6 (pass 18a; LIFECYCLE 1.7): a prompt beside the
  // decisions (approving doesn't list the attorney: record the licence
  // check).
  readonly notice?: ReactNode;
}) {
  const blocked = actions.filter(
    (action) => action.offered === null && action.reason !== null,
  );
  return (
    <div className="st-decbar" role="group" aria-label={label}>
      {notice === null ? null : <p className="st-decnote">{notice}</p>}
      <div className="st-decbtns">
        {actions.map((action) =>
          action.offered !== null ? (
            <span key={action.key} className="st-decitem">
              {action.offered}
            </span>
          ) : (
            <button
              key={action.key}
              type="button"
              className="btn btn-sm btn-line st-decoff"
              aria-disabled="true"
              aria-describedby={`${id}-${action.key}`}
            >
              {action.label}
            </button>
          ),
        )}
      </div>
      {blocked.length === 0 ? null : (
        <ul className="st-decwhy">
          {blocked.map((action) => (
            <li key={action.key} id={`${id}-${action.key}`}>
              <b>{action.label}</b>
              {` — ${action.reason}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// One row of a record's list of items (a claim, a factor, an
// authorisation): its name, its plain status and an optional detail and
// link under it.
export function ItemRow({
  id,
  title,
  status,
  detail,
  children,
}: {
  readonly id?: string;
  readonly title: ReactNode;
  readonly status?: { readonly tone: Tone; readonly label: ReactNode };
  readonly detail?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <li className="st-item" id={id}>
      <div className="st-itemtop">
        <span className="st-itemt">{title}</span>
        {status === undefined ? null : (
          <Pill tone={status.tone}>{status.label}</Pill>
        )}
      </div>
      {detail === undefined ? null : <p className="st-itemd">{detail}</p>}
      {children}
    </li>
  );
}

export function ItemList({
  label,
  children,
}: {
  readonly label?: string;
  readonly children: ReactNode;
}) {
  return (
    <ul className="st-items" aria-label={label}>
      {children}
    </ul>
  );
}
