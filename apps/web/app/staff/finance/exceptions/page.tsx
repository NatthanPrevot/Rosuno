// Finance: reconciliation exceptions (MVP-001 S7; PS section 22.5; TA section
// 26; PM INV-11).
//
// Rendered on the server for every request. Access needs the global
// manage_financial_operations capability at aal2 (the database decides
// again). Open exceptions, or resolved ones, are listed one page at a time,
// most recent first: the type, severity, source, the payment concerned, when
// it was detected, the evidence the database kept (identifiers, amounts and
// statuses; never card data or a raw provider payload), whether it is
// assigned (to the caller or another staff member) and, once resolved, the
// resolution notes. An open exception can be assigned to oneself, have its
// assignment cleared, or be resolved once with notes; each change is audited.
// The two query values read, status and page, only choose the list and the
// page; the server checks both. MVP-001 S8: review items about a Request or a
// Consultation (eligibility and jurisdiction changes, PM rows 37-45) are
// listed the same way; the payment link is offered only for an exception
// whose canonical object is a payment transaction. MVP-001 S11: the database
// lists here only the financial family (the payment, ledger and provider
// discrepancies and the cancellation, outcome and retained-funds reviews);
// the compliance family is on the compliance review items page and the
// operations family on the consultation operations page, each under its own
// capability.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, Platform › Finance,
// payment exceptions): the design's status tabs above one card per exception
// (its kind, severity pill, facts, the kept evidence as a quiet note, the
// payment link and the unchanged forms), then the pager.
//
// DEV-001 release 5, pass 16c (the owner's directive): each card says in
// plain words what happened, its state and the next action, and links to the
// payment record and, where the payment's request has one, the consultation
// record (the payment record's own existing read, staff_payment_consultation;
// no new write). The type, severity and source codes, the identifiers and
// the evidence the database kept stay under "Technical details".

import type { Metadata } from "next";
import { connection } from "next/server";

import { staffConsultationPathFor } from "../../../../src/application/consultation-outcomes.ts";
import {
  EXCEPTION_STATUSES,
  resolveFinanceConsultationPayment,
  resolveFinanceExceptions,
  resolveFinancePaymentConsultation,
} from "../../../../src/application/finance-workspace.ts";
import { isUuid } from "../../../../src/application/professional-records.ts";
import { FINANCE_SOURCES } from "../../../../src/infrastructure/payments/payment-adapter.ts";
import { AppLink } from "../../../../src/presentation/app-link.tsx";
import {
  exceptionNextStepOf,
  exceptionStateOf,
  paymentExceptionWordsOf,
  severityLabelOf,
  sourceLabelOf,
} from "../../../../src/presentation/exception-labels.ts";
import { LocalTime } from "../../../../src/presentation/local-time.tsx";
import { RecordedNotice } from "../../../../src/presentation/recorded-notice.tsx";
import {
  EXCEPTION_STATUS_LINKS,
  SEVERITY_TONES,
} from "../../../../src/presentation/payment-labels.ts";
import { TechnicalDetails } from "../../../../src/presentation/staff-record.tsx";
import {
  Block,
  Empty,
  KeyValues,
  PagerRow,
  Pill,
  TabLinks,
} from "../../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import { refusalPage, StaffFrame } from "../../frame.tsx";
import { AssignExceptionForm, ResolveExceptionForm } from "../forms.tsx";

// DEV-001 release 6 (pass 18d): the reviews that ask a person what happens
// to a payment (a cancellation, a recorded outcome, money still held after a
// request ended). Each is decided with the existing writes only: release
// the authorization or request a refund on the payment record, or keep the
// payment, then resolve the review with notes.
const PAYMENT_DECISION_TYPES: readonly string[] = Object.freeze([
  "cancellation_payment_review",
  "outcome_payment_review",
  "funds_retained_after_request_end",
]);

export const metadata: Metadata = {
  title: "Payment reviews",
  robots: { index: false, follow: false },
};

export default async function ReconciliationExceptionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly status?: string | string[];
    readonly page?: string | string[];
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp(
    "staff",
    "/staff/finance/exceptions",
    null,
    searchParams,
  );
  const { status, page } = await searchParams;
  const view = await resolveFinanceExceptions(FINANCE_SOURCES, status, page);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/finance/exceptions", "Finance");
  }
  const base = EXCEPTION_STATUS_LINKS[view.exceptionStatus].href;
  // DEV-001 pass 16c: the consultation of each listed payment's request (the
  // payment record's own read), for the cards' links; a payment without one,
  // or one not read, is linked without it.
  const paymentIds = [
    ...new Set(
      view.exceptions.flatMap((exception) =>
        exception.canonicalType === "payment_transaction" &&
        exception.canonicalId !== null
          ? [exception.canonicalId]
          : [],
      ),
    ),
  ];
  const consultations = new Map(
    await Promise.all(
      paymentIds.map(
        async (paymentId) =>
          [
            paymentId,
            await resolveFinancePaymentConsultation(FINANCE_SOURCES, paymentId),
          ] as const,
      ),
    ),
  );
  // DEV-001 release 6 (pass 18d): the payment of a decision review that
  // names only its consultation (the consultation record's own read).
  const reviewConsultations = [
    ...new Set(
      view.exceptions.flatMap((exception) =>
        exception.status === "open" &&
        PAYMENT_DECISION_TYPES.includes(exception.exceptionType) &&
        exception.canonicalType !== "payment_transaction"
          ? [
              exception.canonicalType === "consultation" &&
              isUuid(exception.canonicalId)
                ? exception.canonicalId
                : exception.sourceType === "consultation" &&
                    isUuid(exception.sourceId)
                  ? exception.sourceId
                  : null,
            ].filter((id): id is string => id !== null)
          : [],
      ),
    ),
  ];
  const reviewPayments = new Map(
    await Promise.all(
      reviewConsultations.map(
        async (consultation) =>
          [
            consultation,
            await resolveFinanceConsultationPayment(
              FINANCE_SOURCES,
              consultation,
            ),
          ] as const,
      ),
    ),
  );
  const consultationOf = (
    exception: (typeof view.exceptions)[number],
  ): string | null => {
    if (exception.sourceType === "consultation" && isUuid(exception.sourceId)) {
      return exception.sourceId;
    }
    if (
      exception.canonicalType === "consultation" &&
      isUuid(exception.canonicalId)
    ) {
      return exception.canonicalId;
    }
    return exception.canonicalType === "payment_transaction" &&
      exception.canonicalId !== null
      ? (consultations.get(exception.canonicalId) ?? null)
      : null;
  };
  return (
    <StaffFrame
      title="Payment reviews"
      subtitle="Payments a person must check: provider disagreements and decisions about a payment."
      lead={
        <p>
          A reconciliation exception records a disagreement between Rosuno and
          the payment provider, or a provider operation that could not be
          completed. It is reviewed and resolved here; nothing is corrected
          silently.
        </p>
      }
      local
    >
      {/* DEV-001 release 6 staging fixes (final retest): a resolved
          exception leaves the open list, so the list says it was recorded. */}
      <RecordedNotice />
      <TabLinks
        label="Exceptions by status"
        links={EXCEPTION_STATUSES.map((entry) => ({
          href: EXCEPTION_STATUS_LINKS[entry].href,
          label: EXCEPTION_STATUS_LINKS[entry].title,
        }))}
        current={base}
      />
      {view.exceptions.length === 0 ? (
        <section className="st-listbox" aria-label="Exceptions">
          <Empty
            title={
              view.pager.page === 1
                ? "There are no exceptions in this list."
                : "There are no exceptions on this page."
            }
          />
        </section>
      ) : (
        view.exceptions.map((exception) => {
          const words = paymentExceptionWordsOf(exception.exceptionType);
          const consultationId = consultationOf(exception);
          const paymentId =
            exception.canonicalType === "payment_transaction"
              ? exception.canonicalId
              : consultationId === null
                ? null
                : (reviewPayments.get(consultationId) ?? null);
          const decides =
            exception.status === "open" &&
            PAYMENT_DECISION_TYPES.includes(exception.exceptionType);
          return (
            <section
              key={exception.id}
              className="w-card st-panel st-exc"
              aria-labelledby={`exception-${exception.id}`}
            >
              <div className="st-ptop">
                <h2 className="st-h2" id={`exception-${exception.id}`}>
                  {words.title}
                </h2>
                <span className="grow"></span>
                <Pill tone={SEVERITY_TONES[exception.severity] ?? "neutral"}>
                  {severityLabelOf(exception.severity)}
                </Pill>
              </div>
              <div className="st-excsay">
                <p>
                  <b>What happened</b>
                  {words.happened}
                </p>
                <p>
                  <b>Next step</b>
                  {exceptionNextStepOf(exception)}
                </p>
              </div>
              <KeyValues
                items={[
                  ["State", exceptionStateOf(exception)],
                  [
                    "Detected",
                    <LocalTime key="detected" at={exception.detectedAt} />,
                  ],
                  ["Found by", sourceLabelOf(exception.sourceType)],
                ]}
              />
              {paymentId === null && consultationId === null ? null : (
                <div className="st-links">
                  {paymentId === null ? null : (
                    <AppLink
                      className="btn btn-line btn-sm"
                      href={`/staff/finance/${paymentId}`}
                    >
                      Open the payment record
                    </AppLink>
                  )}
                  {consultationId === null ? null : (
                    <AppLink
                      className="btn btn-line btn-sm"
                      href={staffConsultationPathFor(consultationId)}
                    >
                      Open the consultation record
                    </AppLink>
                  )}
                </div>
              )}
              {exception.status === "resolved" ? (
                <Block title="Resolution">
                  <p className="st-note">
                    {"Resolved "}
                    {exception.resolvedAt === null ? null : (
                      <LocalTime at={exception.resolvedAt} />
                    )}
                    {`: ${exception.resolutionNotes ?? ""}`}
                  </p>
                </Block>
              ) : (
                <>
                  {decides ? (
                    <Block title="Decide what happens to the payment">
                      {paymentId === null ? (
                        <p className="st-emd">
                          No payment is linked to this review, so there is
                          nothing to release or refund. Resolve it with notes.
                        </p>
                      ) : (
                        <ol className="st-decide">
                          <li>
                            <b>Release the hold</b> if nothing was charged and
                            the client should not pay.{" "}
                            <AppLink
                              className="st-link"
                              href={`/staff/finance/${paymentId}#release`}
                            >
                              Release on the payment record
                            </AppLink>
                          </li>
                          <li>
                            <b>Refund</b> if the client was charged and money
                            should go back.{" "}
                            <AppLink
                              className="st-link"
                              href={`/staff/finance/${paymentId}#refund`}
                            >
                              Request a refund on the payment record
                            </AppLink>
                          </li>
                          <li>
                            <b>Keep the payment</b> if it stands as charged:
                            nothing to change; say why when you resolve.
                          </li>
                        </ol>
                      )}
                      <p className="st-emd">
                        Then resolve this review with notes that say what you
                        decided. Whether money is owed back is decided by the
                        applicable refund and cancellation policies, which are
                        not decided yet.
                      </p>
                    </Block>
                  ) : null}
                  <AssignExceptionForm
                    exception={exception.id}
                    assign={exception.assignedToMe ? "nobody" : "me"}
                  />
                  <ResolveExceptionForm exception={exception.id} />
                </>
              )}
              <TechnicalDetails
                items={[
                  ["Exception", exception.id],
                  ["Type", exception.exceptionType],
                  ["Severity", exception.severity],
                  [
                    "Source",
                    exception.sourceId === null
                      ? exception.sourceType
                      : `${exception.sourceType} ${exception.sourceId}`,
                  ],
                  [
                    "Concerns",
                    exception.canonicalId === null
                      ? exception.canonicalType
                      : `${exception.canonicalType} ${exception.canonicalId}`,
                  ],
                  ["Detected, exact instant", exception.detectedAt],
                  ["Evidence kept", exception.evidence],
                ]}
              />
            </section>
          );
        })
      )}
      {view.pager.page === 1 && !view.pager.hasNext ? null : (
        <PagerRow
          note={`Page ${view.pager.page} of this list.`}
          previous={
            view.pager.page > 1
              ? view.pager.page === 2
                ? base
                : `${base}&page=${view.pager.page - 1}`
              : null
          }
          next={
            view.pager.hasNext ? `${base}&page=${view.pager.page + 1}` : null
          }
        />
      )}
    </StaffFrame>
  );
}
