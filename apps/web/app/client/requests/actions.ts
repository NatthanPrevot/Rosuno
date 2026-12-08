"use server";

// Consultation Request server actions (MVP-001 S6; MBS section 11).
//
// Each action hands the submitted form and this request's trusted ports to
// the consultation request use cases, which re-establish the verified client
// on the server, check the environment binding, and ask the database to
// create or withdraw the Request; only the database's fixed outcome comes
// back. Next.js accepts these only as POST requests and applies its Server
// Action origin checks. The previous state comes back from the browser and is
// never read. Nothing the browser sends chooses an identity, a price, a
// deadline or an attorney. A created Request opens its own page; a withdrawal
// refreshes it. An unavailable or unknown outcome also writes one log line
// naming the action and the outcome, with nothing the client submitted.
//
// DEV-001 pass 3 (N-C1): a created Request goes straight to that payment step.
//
// MVP-001 S7: the payment authorization action hands the form (only the
// Request id) and the trusted payment ports to the client payment use case,
// which checks that payments are configured and the environment is bound
// before the database creates (or finds) the attempt; the client is then sent
// to the payment provider's hosted page, whose address the server itself
// reads from the provider. Nothing the browser sends chooses an amount, a
// currency, a provider or a destination.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  submitBookingMatter,
  type BookingMatterState,
} from "../../../src/application/booking-matter.ts";
import {
  authorizeRequestPayment,
  type AuthorizeActionState,
} from "../../../src/application/client-payments.ts";
import {
  createConsultationRequest,
  requestPathFor,
  withdrawConsultationRequest,
  type RequestActionState,
  type WithdrawActionState,
} from "../../../src/application/consultation-request.ts";
import { isUuid } from "../../../src/application/professional-records.ts";
import { DISCOVERY_SOURCES } from "../../../src/infrastructure/discovery/discovery-adapter.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import { CLIENT_PAYMENT_SOURCES } from "../../../src/infrastructure/payments/payment-adapter.ts";
import {
  BOOKING_REQUEST_SOURCES,
  REQUEST_SOURCES,
} from "../../../src/infrastructure/requests/consultation-request-adapter.ts";

// DEV-001 release 6 (pass 18b; the owner's directive: the booking is one
// cohesive flow, never a detour through the Legal matters area): the legal
// matter answered inside the Review. The form posts the answers with the
// booking's checked selection and choice; the booking matter use case checks
// them, resumes the named draft or starts one, saves one revision, submits
// it and records the selection, each through its existing use case and the
// database's own function, and answers the Review of exactly the Referral
// the database created (the state's destination, opened with the App
// Router). Nothing the browser sends chooses an identity or a destination.
export async function bookingMatterAction(
  _previous: BookingMatterState,
  formData: FormData,
): Promise<BookingMatterState> {
  const state = await submitBookingMatter(DISCOVERY_SOURCES, formData);
  if (state.status === "unavailable" || state.status === "outcome-unknown") {
    await logRequestEvent("warn", "consultation_request.action_not_completed", {
      operation: "bookingMatter",
      outcome: state.status,
    });
  }
  // DEV-001 release 6 staging fixes (F5): a recorded selection opens its
  // Review from the form (the state's destination). Revalidating here made
  // the action answer with this page drawn again, where the new legal matter
  // now stood in the list of open matters: the form was drawn anew without
  // the state, so the client was asked "Which legal matter is this for?"
  // about the matter they had just answered. The Review and the account
  // pages are dynamic and read afresh when opened.
  if (
    state.status !== "idle" &&
    state.status !== "malformed" &&
    state.status !== "created"
  ) {
    revalidatePath("/client");
    revalidatePath("/client/intakes");
  }
  return state;
}

// DEV-001 release 6 (pass 17a): a created Request whose payment step does
// not open the provider's hosted page answers with the Request's own page as
// the state's destination, which the form opens with the App Router (a
// redirect to it was a document load on Staging); the provider's hosted page
// is another origin and stays a redirect (a full navigation).
export type CreateRequestActionState = RequestActionState & {
  readonly destination?: string;
};

export async function createRequestAction(
  _previous: CreateRequestActionState,
  formData: FormData,
): Promise<CreateRequestActionState> {
  // DEV-001 release 6 staging fixes (M3): the new Request's own jobs (its
  // notifications) run right after the response, not before the payment
  // step; the payment step runs only its checkout job inline.
  const state = await createConsultationRequest(
    BOOKING_REQUEST_SOURCES,
    formData,
  );
  if (state.status === "unavailable" || state.status === "outcome-unknown") {
    await logRequestEvent("warn", "consultation_request.action_not_completed", {
      operation: "createRequest",
      outcome: state.status,
    });
  }
  if (state.status === "created") {
    // DEV-001 pass 3 (N-C1): one click. The new Request's payment step
    // starts at once through the same use case as the authorization form
    // (only the new Request's id; the server decides everything again) and
    // the client goes straight to the provider's hosted page; any other
    // answer opens the Request's page, which still offers the payment.
    const payment = new FormData();
    payment.set("request", state.requestId);
    const next = await authorizeRequestPayment(CLIENT_PAYMENT_SOURCES, payment);
    if (
      next.status === "unavailable" ||
      next.status === "outcome-unknown" ||
      next.status === "payments-unavailable"
    ) {
      await logRequestEvent("warn", "payments.action_not_completed", {
        operation: "authorizePayment",
        outcome: next.status,
      });
    }
    if (next.status === "redirect") {
      redirect(next.url);
    }
    // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 9): payments
    // could not open at Send (the provider or the payment configuration is
    // unavailable): the new Request, which never reached the attorney, is
    // withdrawn through the client's own withdrawal and the client is told
    // to try again shortly. When the withdrawal is not confirmed the
    // Request's own page opens as before.
    if (
      next.status === "payments-unavailable" ||
      next.status === "configuration-unavailable"
    ) {
      const withdrawal = new FormData();
      withdrawal.set("request", state.requestId);
      const withdrawn = await withdrawConsultationRequest(
        REQUEST_SOURCES,
        withdrawal,
      );
      // DEV-001 release 6 staging fixes (final retest): no revalidation
      // here. Revalidating made the action answer with the Review drawn
      // again, which now found the (withdrawn) Request on this selection and
      // showed "Already requested" in place of this answer. The account and
      // Request pages are dynamic and read afresh when opened.
      if (withdrawn.status === "withdrawn" || withdrawn.status === "expired") {
        return Object.freeze({ status: "payments-unavailable" });
      }
      await logRequestEvent(
        "warn",
        "consultation_request.action_not_completed",
        {
          operation: "withdrawUnpayableRequest",
          outcome: withdrawn.status,
        },
      );
    }
    revalidatePath("/client");
    return Object.freeze({
      ...state,
      destination: requestPathFor(state.requestId),
    });
  }
  return state;
}

export async function withdrawRequestAction(
  _previous: WithdrawActionState,
  formData: FormData,
): Promise<WithdrawActionState> {
  const state = await withdrawConsultationRequest(REQUEST_SOURCES, formData);
  if (state.status === "unavailable" || state.status === "outcome-unknown") {
    await logRequestEvent("warn", "consultation_request.action_not_completed", {
      operation: "withdrawRequest",
      outcome: state.status,
    });
  }
  if (state.status === "withdrawn" || state.status === "expired") {
    const request = formData.get("request");
    if (isUuid(request)) {
      revalidatePath(requestPathFor(request));
    }
  }
  return state;
}

export async function authorizePaymentAction(
  _previous: AuthorizeActionState,
  formData: FormData,
): Promise<AuthorizeActionState> {
  const state = await authorizeRequestPayment(CLIENT_PAYMENT_SOURCES, formData);
  if (
    state.status === "unavailable" ||
    state.status === "outcome-unknown" ||
    state.status === "payments-unavailable"
  ) {
    await logRequestEvent("warn", "payments.action_not_completed", {
      operation: "authorizePayment",
      outcome: state.status,
    });
  }
  const request = formData.get("request");
  if (isUuid(request)) {
    revalidatePath(requestPathFor(request));
  }
  if (state.status === "redirect") {
    redirect(state.url);
  }
  return state;
}
