// Finance: one payment (MVP-001 S7; PS sections 22.2, 22.3 and 23.1; FP-1).
//
// Rendered on the server for every request. The route segment only names
// which payment to show; an unknown id gets the not-found page, and access
// needs the global manage_financial_operations capability at aal2 (the
// database decides again). The page shows the payment's recorded state and
// amounts, the Fee Calculation components, the provider reference, the FP-1
// provenance (jurisdiction, Regulatory Mode and the seven policy versions),
// its ledger entries in posting order, and its provider event receipts (type
// and processing outcome; no payload). Rosuno holds no card data. Staff can
// request a refund within what remains of each component, with a reason (the
// refund entitlement is policy, not decided here), and ask the worker to
// reconcile this payment with the provider.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, the Finance record): the
// design's record panel with the state pill and the client total as its key
// fact, the recorded state, the Fee Calculation components, the provenance,
// the ledger, the provider events, the payment's dispute timeline and the
// unchanged reconciliation and refund forms. The dispute timeline (E4) is the
// finance workspace's own read of this payment's provider dispute events
// (resolveFinanceDisputeTimeline, the same sources and the same global
// capability as the payment), asked only once the payment itself is shown,
// oldest first; a timeline that cannot be read says so without withholding
// the payment. What the parties see of a dispute and its outcome wait for a
// decision (A18) and are not offered.
//
// DEV-001 pass 8 (hosted E2E D12): the record names the attorney (the
// recorded display name, read through the finance read of the parties under
// the same global capability at aal2; never the client's name), and the
// Request leads to its consultation record when one exists (a Request has no
// staff record page of its own); without a readable answer the name is not
// shown.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import {
  REFUND_COMPONENTS,
  resolveFinanceDisputeTimeline,
  resolveFinancePaymentConsultation,
  resolveFinancePaymentParties,
  resolveFinancePayment,
  resolvePaymentRefundRequests,
  type DisputeEventType,
  type RefundComponent,
} from "../../../../src/application/finance-workspace.ts";
import { staffConsultationPathFor } from "../../../../src/application/consultation-outcomes.ts";
import { FINANCE_SOURCES } from "../../../../src/infrastructure/payments/payment-adapter.ts";
import { AppLink, Table } from "../../../../src/presentation/design-system.tsx";
import { severityLabelOf } from "../../../../src/presentation/exception-labels.ts";
import { codeWordsOf } from "../../../../src/presentation/operations-labels.ts";
import { REQUEST_STATE_LABELS } from "../../../../src/presentation/request-labels.ts";
import { TechnicalDetails } from "../../../../src/presentation/staff-record.tsx";
import {
  ENTRY_TYPE_LABELS,
  moneySummaryOf,
  moneyText,
  NO_NAME_RECORDED,
  REFUND_NOTE,
  REFUND_OUTCOME_LABELS,
  REFUND_OUTCOME_TONES,
  refundStepsOf,
  STAFF_PAYMENT_STATE_LABELS,
} from "../../../../src/presentation/payment-labels.ts";
import {
  Block,
  KeyFact,
  KeyValues,
  NotAvailableYet,
  Pill,
  RecordPanel,
  Steps,
  Timeline,
} from "../../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import { refusalPage } from "../../frame.tsx";
import { ReconcileForm, RefundForm, ReleaseForm } from "../forms.tsx";
import { RecordedNotice } from "../../../../src/presentation/recorded-notice.tsx";
import {
  LocalTime,
  LocalZoneLabel,
} from "../../../../src/presentation/local-time.tsx";

export const metadata: Metadata = {
  title: "Payment",
  robots: { index: false, follow: false },
};

const POLICY_TYPES = Object.freeze([
  "referral",
  "payment",
  "fee",
  "payment_flow",
  "engagement",
  "cancellation",
  "refund",
]);

// The provider dispute events of the timeline.
const DISPUTE_EVENT_LABELS: Readonly<Record<DisputeEventType, string>> = {
  dispute_opened: "Dispute opened",
  dispute_updated: "Dispute updated",
  dispute_closed: "Dispute closed",
};

function decimalText(minor: number, currency: string): string {
  const digits =
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2;
  return (minor / 10 ** digits).toFixed(digits);
}

export default async function FinancePaymentPage({
  params,
}: {
  readonly params: Promise<{ readonly payment: string }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/finance/[payment]", params);
  const { payment: paymentId } = await params;
  const view = await resolveFinancePayment(FINANCE_SOURCES, paymentId);
  if (view.status === "not-found") {
    notFound();
  }
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/finance/[payment]", "Finance", params);
  }
  const disputes = await resolveFinanceDisputeTimeline(
    FINANCE_SOURCES,
    paymentId,
  );
  // DEV-001 pass 3 (REC-4): the Consultation of this payment's Request, for
  // its record link (shown without it when there is none or it cannot be
  // read).
  const consultationId = await resolveFinancePaymentConsultation(
    FINANCE_SOURCES,
    paymentId,
  );
  // DEV-001 pass 8 (hosted E2E D12): the payment's attorney.
  const parties =
    (await resolveFinancePaymentParties(FINANCE_SOURCES, [paymentId])).get(
      paymentId,
    ) ?? null;
  const { payment, ledger, receipts, refundable } = view;
  // DEV-001 release 6 (pass 18d): each refund request and its recorded
  // outcome (null when they could not be read).
  const refundRequests = await resolvePaymentRefundRequests(
    FINANCE_SOURCES,
    paymentId,
  );
  // DEV-001 pass 16c: the request in words (its identifier under Technical
  // details).
  const requestText = `${payment.requestPath === "instant" ? "Talk Now" : "Scheduled"} request · ${
    Object.hasOwn(REQUEST_STATE_LABELS, payment.requestState)
      ? REQUEST_STATE_LABELS[
          payment.requestState as keyof typeof REQUEST_STATE_LABELS
        ].label
      : "state not recognised"
  }`;
  const refundableNow =
    payment.state === "captured" || payment.state === "partially_refunded";
  const remaining = Object.fromEntries(
    REFUND_COMPONENTS.map((component) => [
      component,
      moneyText(refundable[component], payment.currency),
    ]),
  ) as Record<RefundComponent, string>;
  // The remaining amounts as plain decimals, for the refund form's
  // "Refund everything that remains".
  const full = Object.fromEntries(
    REFUND_COMPONENTS.map((component) => [
      component,
      decimalText(refundable[component], payment.currency),
    ]),
  ) as Record<RefundComponent, string>;
  return (
    <RecordPanel
      titleId="staff-configuration-title"
      title="Payment"
      sub={
        <>
          {"Created "}
          <LocalTime at={payment.createdAt} />
          {" · "}
          <LocalZoneLabel prefix="times in" />
        </>
      }
      pill={{
        tone: "neutral",
        label: STAFF_PAYMENT_STATE_LABELS[payment.state],
      }}
      back={{ href: "/staff/finance", label: "All payments" }}
    >
      {/* DEV-001 release 6 staging fixes (F19): a recorded refund request. */}
      <RecordedNotice />
      <KeyFact
        label="Client total"
        value={moneyText(payment.totalMinor, payment.currency)}
      />
      <div className="st-payhero">
        {moneySummaryOf(payment).map((line) => (
          <p key={line} className="st-note">
            {line}
          </p>
        ))}
        <p className="st-note">
          {parties === null || parties.requestId !== payment.requestId
            ? null
            : `${parties.attorneyName ?? NO_NAME_RECORDED} · `}
          {consultationId === null ? (
            requestText
          ) : (
            <AppLink
              className="link"
              href={staffConsultationPathFor(consultationId)}
            >
              {requestText} — open the consultation
            </AppLink>
          )}
        </p>
      </div>
      {/* DEV-001: what staff can do with this payment comes first, each as
          one button that opens only its own small form. */}
      {refundableNow ||
      payment.providerReference !== null ||
      payment.state === "authorized" ||
      payment.state === "pending_authorization" ? (
        <div className="st-payacts" aria-label="Actions">
          {refundableNow ? (
            <details
              className="st-tech st-act-details st-act-primary"
              id="refund"
            >
              <summary>Refund</summary>
              <div className="st-tech-body">
                <p className="st-emd">{REFUND_NOTE}</p>
                <RefundForm
                  payment={payment.id}
                  remaining={remaining}
                  full={full}
                />
              </div>
            </details>
          ) : null}
          {payment.state === "authorized" ||
          payment.state === "pending_authorization" ? (
            <details className="st-tech st-act-details" id="release">
              <summary>Release the authorization</summary>
              <div className="st-tech-body">
                <p className="st-emd">
                  Releases an authorization that was never captured, once its
                  consultation has a terminal outcome and nothing is open; the
                  release itself runs as a background job.
                </p>
                <ReleaseForm payment={payment.id} />
              </div>
            </details>
          ) : null}
          {payment.providerReference === null ? null : (
            <details className="st-tech st-act-details">
              <summary>Check with the payment provider</summary>
              <div className="st-tech-body">
                <p className="st-emd">
                  Asks the provider for this payment&apos;s current state and
                  records any difference.
                </p>
                <ReconcileForm
                  payment={payment.id}
                  label="Reconcile this payment"
                />
              </div>
            </details>
          )}
        </div>
      ) : null}
      {refundRequests !== null && refundRequests.length === 0 ? null : (
        <Block title="Refunds">
          {refundRequests === null ? (
            <p className="st-emd">
              The refund requests could not be shown right now.
            </p>
          ) : (
            refundRequests.map((request) => (
              <section
                key={request.id}
                className="st-refund"
                aria-label={`Refund of ${moneyText(request.amountMinor, request.currency)}`}
              >
                <div className="st-ptop">
                  <b>{moneyText(request.amountMinor, request.currency)}</b>
                  <span className="grow"></span>
                  <Pill tone={REFUND_OUTCOME_TONES[request.outcome]}>
                    {REFUND_OUTCOME_LABELS[request.outcome]}
                  </Pill>
                </div>
                <Steps
                  label="Refund progress"
                  steps={refundStepsOf(request.outcome)}
                />
                <KeyValues
                  items={[
                    [
                      "Requested",
                      <LocalTime key="at" at={request.requestedAt} />,
                    ],
                    ...(request.decidedAt === null
                      ? []
                      : ([
                          [
                            request.outcome === "refused"
                              ? "Refused"
                              : "Confirmed",
                            <LocalTime key="decided" at={request.decidedAt} />,
                          ],
                        ] as const)),
                    ["Reason given", request.reason ?? "No reason recorded"],
                    [
                      "Attorney's share",
                      moneyText(
                        request.components.attorney_share,
                        request.currency,
                      ),
                    ],
                    [
                      "Platform fee",
                      moneyText(
                        request.components.platform_fee,
                        request.currency,
                      ),
                    ],
                    [
                      "Client fee",
                      moneyText(
                        request.components.client_fee,
                        request.currency,
                      ),
                    ],
                    [
                      "Other required fee",
                      moneyText(
                        request.components.other_required_fee,
                        request.currency,
                      ),
                    ],
                  ]}
                />
              </section>
            ))
          )}
        </Block>
      )}
      <Block title="Where the money goes">
        <KeyValues
          items={[
            [
              "Attorney's listed price",
              moneyText(payment.listedPriceMinor, payment.currency),
            ],
            [
              "Platform fee",
              moneyText(payment.platformFeeMinor, payment.currency),
            ],
            ["Client fee", moneyText(payment.clientFeeMinor, payment.currency)],
            [
              "Other required fee",
              moneyText(payment.otherFeeMinor, payment.currency),
            ],
            ["Client total", moneyText(payment.totalMinor, payment.currency)],
          ]}
        />
      </Block>
      <details className="st-tech">
        <summary>Payment record, ledger and provider events</summary>
        <div className="st-tech-body">
          <Block title="Recorded state">
            <KeyValues
              items={[
                ["State", STAFF_PAYMENT_STATE_LABELS[payment.state]],
                [
                  "Request",
                  consultationId === null ? (
                    requestText
                  ) : (
                    <AppLink
                      key="request"
                      className="link"
                      href={staffConsultationPathFor(consultationId)}
                    >
                      {requestText}
                    </AppLink>
                  ),
                ],
                ...(parties === null || parties.requestId !== payment.requestId
                  ? []
                  : ([
                      ["Attorney", parties.attorneyName ?? NO_NAME_RECORDED],
                    ] as const)),
                ...(consultationId === null
                  ? []
                  : ([
                      [
                        "Consultation",
                        <AppLink
                          key="consultation"
                          className="link"
                          href={staffConsultationPathFor(consultationId)}
                        >
                          Open the consultation record
                        </AppLink>,
                      ],
                    ] as const)),
                [
                  "Authorized",
                  payment.authorizedMinor === null ? (
                    "None"
                  ) : (
                    <>
                      {moneyText(payment.authorizedMinor, payment.currency)}
                      {payment.authorizedAt === null ? null : (
                        <>
                          {" on "}
                          <LocalTime at={payment.authorizedAt} />
                        </>
                      )}
                    </>
                  ),
                ],
                [
                  "Captured",
                  payment.capturedMinor === null ? (
                    "None"
                  ) : (
                    <>
                      {moneyText(payment.capturedMinor, payment.currency)}
                      {payment.capturedAt === null ? null : (
                        <>
                          {" on "}
                          <LocalTime at={payment.capturedAt} />
                        </>
                      )}
                    </>
                  ),
                ],
                [
                  "Refunded",
                  moneyText(payment.refundedMinor, payment.currency),
                ],
                ...(payment.failedAt === null
                  ? []
                  : ([
                      ["Failed", <LocalTime at={payment.failedAt} />],
                    ] as const)),
                [
                  "Provider",
                  `${payment.providerCode}${payment.providerReference === null ? "" : `: ${payment.providerReference}`}`,
                ],
                ["Created", <LocalTime at={payment.createdAt} />],
              ]}
            />
          </Block>
          {/* DEV-001 pass 16c: the identifiers the payment was made under,
          under Technical details (they are identifiers, not words). */}
          <Block title="Provenance">
            <p className="st-emd">
              The jurisdiction, regulatory mode and policy versions this payment
              was made under are kept with it.
            </p>
            <TechnicalDetails
              items={[
                ["Request", payment.requestId],
                ["Jurisdiction", payment.jurisdictionId],
                ["Regulatory Mode", payment.regulatoryModeId],
                ...POLICY_TYPES.map(
                  (type) =>
                    [
                      `${type.replaceAll("_", " ")} policy version`,
                      payment.policies[type],
                    ] as const,
                ),
              ]}
            />
          </Block>
          {/* DEV-001 release 6 (pass 18d): the ledger and the provider events,
          collapsed below the plain summary. */}
          <Block title="Ledger">
            {ledger.length === 0 ? (
              <p className="st-emd">
                There are no ledger entries for this payment.
              </p>
            ) : (
              <Table id="finance-ledger" caption="Ledger entries">
                <thead>
                  <tr>
                    <th scope="col">Effective</th>
                    <th scope="col">Entry</th>
                    <th scope="col">Direction</th>
                    <th scope="col">Amount</th>
                    <th scope="col">Source</th>
                  </tr>
                </thead>
                <tbody>
                  {ledger.map((line) => (
                    <tr key={line.id}>
                      <td>
                        <LocalTime at={line.effectiveAt} />
                      </td>
                      <td>{ENTRY_TYPE_LABELS[line.entryType]}</td>
                      <td>{line.direction}</td>
                      <td>{moneyText(line.amountMinor, line.currency)}</td>
                      <td>{line.sourceReference}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Block>
          <Block title="Provider events">
            <Timeline
              items={receipts.map((receipt) => ({
                key: receipt.eventReference,
                at: <LocalTime at={receipt.receivedAt} />,
                text: `${codeWordsOf(receipt.eventType)} · ${codeWordsOf(receipt.processing).toLowerCase()}`,
              }))}
              none="No provider event is recorded for this payment."
            />
          </Block>
        </div>
      </details>
      {disputes.status === "ready" && disputes.events.length === 0 ? null : (
        <Block title="Dispute timeline">
          {disputes.status !== "ready" ? (
            <p className="st-emd">
              The dispute events could not be shown right now.
            </p>
          ) : (
            <Timeline
              items={disputes.events.map((event) => ({
                key: event.id,
                at: <LocalTime at={event.detectedAt} />,
                text: (
                  <>
                    {`${DISPUTE_EVENT_LABELS[event.eventType]} · ${severityLabelOf(event.severity).toLowerCase()} · `}
                    {event.status === "resolved" ? (
                      <>
                        {"resolved "}
                        {event.resolvedAt === null ? null : (
                          <LocalTime at={event.resolvedAt} />
                        )}
                      </>
                    ) : (
                      "open"
                    )}
                    <span className="st-tle">{event.evidence}</span>
                    {event.resolutionNotes === null ? null : (
                      <span className="st-tle">{event.resolutionNotes}</span>
                    )}
                  </>
                ),
              }))}
              none="No dispute is recorded for this payment."
            />
          )}
          <NotAvailableYet reason="what the client and the attorney see of a dispute, and how its outcome is recorded, wait for a decision. A dispute changes nothing here by itself." />
        </Block>
      )}
    </RecordPanel>
  );
}
