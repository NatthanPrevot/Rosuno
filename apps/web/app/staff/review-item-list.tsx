// One page of a family's review items (MVP-001 S11): the operations family
// (consultation room discrepancies and undelivered notifications) or the
// compliance family (eligibility and jurisdiction change reviews). Server
// rendered; each open item offers its family's assignment and resolution.
// The evidence is the compact text the database kept (identifiers, states and
// codes; never a message, a document or a provider payload).
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, Admin 1B): the design's
// status tabs above one record card per item (its kind, severity pill, facts,
// the kept evidence as a quiet note, and the family's controls), then the
// pager.

import type {
  FamilyExceptionsView,
  ReviewItemActionState,
} from "../../src/application/consultation-outcomes.ts";
import { AppLink } from "../../src/presentation/app-link.tsx";
import {
  exceptionNextStepOf,
  exceptionStateOf,
  reviewItemWordsOf,
  severityLabelOf,
  sourceLabelOf,
} from "../../src/presentation/exception-labels.ts";
import { LocalTime } from "../../src/presentation/local-time.tsx";
import { RecordedNotice } from "../../src/presentation/recorded-notice.tsx";
import { SEVERITY_TONES } from "../../src/presentation/payment-labels.ts";
import { TechnicalDetails } from "../../src/presentation/staff-record.tsx";
import {
  Block,
  Empty,
  KeyValues,
  PagerRow,
  Pill,
  TabLinks,
} from "../../src/presentation/staff-workspace.tsx";
import { ReviewItemControls } from "./review-items.tsx";

type ItemAction = (
  previous: ReviewItemActionState,
  formData: FormData,
) => Promise<ReviewItemActionState>;

export function ReviewItemList({
  view,
  base,
  pageParameter,
  assignAction,
  resolveAction,
}: {
  readonly view: Extract<FamilyExceptionsView, { status: "ready" }>;
  // The list's own address, with its status.
  readonly base: string;
  // The query value that carries the list's page on its own address (the
  // consultation operations page keeps "page" for its consultation list).
  readonly pageParameter: "items" | "page";
  readonly assignAction: ItemAction;
  readonly resolveAction: ItemAction;
}) {
  const path = base.split("?")[0];
  return (
    <>
      {/* DEV-001 release 6 staging fixes (F19): a resolved item says so. */}
      <RecordedNotice />
      <TabLinks
        label="Review items by status"
        links={[
          { href: `${path}?status=open`, label: "Open items" },
          { href: `${path}?status=resolved`, label: "Resolved items" },
        ]}
        current={`${path}?status=${view.exceptionStatus}`}
      />
      {view.exceptions.length === 0 ? (
        <section className="st-listbox" aria-label="Review items">
          <Empty
            title={
              view.pager.page === 1
                ? "There are no items in this list."
                : "There are no items on this page."
            }
          />
        </section>
      ) : (
        view.exceptions.map((item) => (
          <section
            key={item.id}
            className="w-card st-panel"
            aria-labelledby={`item-${item.id}`}
          >
            <div className="st-ptop">
              <h3 className="st-h2" id={`item-${item.id}`}>
                {reviewItemWordsOf(item.exceptionType).title}
              </h3>
              <span className="grow"></span>
              <Pill tone={SEVERITY_TONES[item.severity] ?? "neutral"}>
                {severityLabelOf(item.severity)}
              </Pill>
            </div>
            {/* DEV-001 pass 16c: in plain words; the codes and the kept
                evidence under Technical details. */}
            <div className="st-excsay">
              <p>
                <b>What happened</b>
                {reviewItemWordsOf(item.exceptionType).happened}
              </p>
              <p>
                <b>Next step</b>
                {exceptionNextStepOf(item, "review")}
              </p>
            </div>
            <KeyValues
              items={[
                ["State", exceptionStateOf(item)],
                ["Detected", <LocalTime key="detected" at={item.detectedAt} />],
                ["Found by", sourceLabelOf(item.sourceType)],
              ]}
            />
            {item.sourceType === "consultation" && item.sourceId !== null ? (
              <div className="st-links">
                <AppLink
                  className="btn btn-line btn-sm"
                  href={`/staff/consultations/${item.sourceId}`}
                >
                  Open the consultation
                </AppLink>
              </div>
            ) : null}
            {item.status === "resolved" ? (
              <Block title="Resolution">
                <p className="st-note">
                  {"Resolved "}
                  {item.resolvedAt === null ? null : (
                    <LocalTime at={item.resolvedAt} />
                  )}
                  {`: ${item.resolutionNotes ?? ""}`}
                </p>
              </Block>
            ) : (
              <ReviewItemControls
                exception={item.id}
                assignedToMe={item.assignedToMe}
                assignAction={assignAction}
                resolveAction={resolveAction}
              />
            )}
            <TechnicalDetails
              items={[
                ["Item", item.id],
                ["Type", item.exceptionType],
                ["Severity", item.severity],
                [
                  "Source",
                  item.sourceId === null
                    ? item.sourceType
                    : `${item.sourceType} ${item.sourceId}`,
                ],
                ["Detected, exact instant", item.detectedAt],
                ["Evidence kept", item.evidence],
              ]}
            />
          </section>
        ))
      )}
      {view.pager.page === 1 && !view.pager.hasNext ? null : (
        <PagerRow
          note={`Page ${view.pager.page} of the review items.${view.pager.hasNext ? " More items are on the next page." : ""}`}
          previous={
            view.pager.page > 1
              ? `${base}&${pageParameter}=${view.pager.page - 1}`
              : null
          }
          next={
            view.pager.hasNext
              ? `${base}&${pageParameter}=${view.pager.page + 1}`
              : null
          }
        />
      )}
    </>
  );
}
