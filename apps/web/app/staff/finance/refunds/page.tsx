// Finance: every refund request (DEV-001 release 6, pass 18d; the owner's
// direction: financial administration and refunds fully usable, with each
// refund's lifecycle shown from authoritative state).
//
// Rendered on the server for every request. Access needs the global
// manage_financial_operations capability at aal2 (the database decides
// again: staff_finance_refunds answers nothing for anyone else). Every
// refund request is listed, newest first, one page at a time, with its
// amount, when it was requested and its recorded outcome: waiting for the
// payment provider, confirmed (its ledger reversal is posted), refused (the
// provider's refusal was recorded) or no outcome recorded. Each row opens
// its payment record, where the request's steps and components are shown.
// Nothing is changed here: refunds are still requested only on the payment
// record and settled only by the provider's observations. The one query
// value read, page, only chooses the page; the server checks it.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolveFinanceRefunds } from "../../../../src/application/finance-workspace.ts";
import { FINANCE_SOURCES } from "../../../../src/infrastructure/payments/payment-adapter.ts";
import { LocalTime } from "../../../../src/presentation/local-time.tsx";
import {
  moneyText,
  REFUND_OUTCOME_LABELS,
  REFUND_OUTCOME_TONES,
} from "../../../../src/presentation/payment-labels.ts";
import {
  Cell,
  Empty,
  ListBox,
  ListRow,
  PagerRow,
  PillCell,
} from "../../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import { refusalPage, StaffFrame } from "../../frame.tsx";

export const metadata: Metadata = {
  title: "Refunds",
  robots: { index: false, follow: false },
};

const COLUMNS = ["Requested", "Amount", "Decided", "Outcome"] as const;
const BASE = "/staff/finance/refunds";

export default async function FinanceRefundsPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly page?: string | string[] }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/finance/refunds", null, searchParams);
  const { page } = await searchParams;
  const view = await resolveFinanceRefunds(FINANCE_SOURCES, page);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/finance/refunds", "Refunds");
  }
  return (
    <StaffFrame
      title="Refunds"
      subtitle="Every refund request and what happened to it."
      lead={
        <p>
          A refund is requested on its payment record, sent to the payment
          provider, and then confirmed or refused by the provider. Whether a
          refund is owed is decided by the applicable refund policy, which is
          not decided yet for any jurisdiction.
        </p>
      }
      local
    >
      <ListBox label="Refund requests" columns={COLUMNS}>
        {view.refunds.length === 0 ? (
          <Empty
            title={
              view.pager.page === 1
                ? "No refund has been requested yet."
                : "There are no refund requests on this page."
            }
          />
        ) : (
          view.refunds.map((refund) => (
            <ListRow
              key={refund.id}
              href={`/staff/finance/${refund.paymentId}`}
              columns={4}
            >
              <Cell label="Requested" strong>
                <LocalTime at={refund.requestedAt} />
              </Cell>
              <Cell label="Amount">
                {moneyText(refund.amountMinor, refund.currency)}
              </Cell>
              <Cell label="Decided">
                {refund.decidedAt === null ? (
                  "Not yet"
                ) : (
                  <LocalTime at={refund.decidedAt} />
                )}
              </Cell>
              <PillCell
                label="Outcome"
                tone={REFUND_OUTCOME_TONES[refund.outcome]}
              >
                {REFUND_OUTCOME_LABELS[refund.outcome]}
              </PillCell>
            </ListRow>
          ))
        )}
      </ListBox>
      {view.pager.page === 1 && !view.pager.hasNext ? null : (
        <PagerRow
          note={`Page ${view.pager.page} of the refund requests.`}
          previous={
            view.pager.page > 1
              ? view.pager.page === 2
                ? BASE
                : `${BASE}?page=${view.pager.page - 1}`
              : null
          }
          next={
            view.pager.hasNext ? `${BASE}?page=${view.pager.page + 1}` : null
          }
        />
      )}
    </StaffFrame>
  );
}
