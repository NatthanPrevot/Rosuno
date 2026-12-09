// Server-only saved-payment-method adapter (DEV-001).
//
// Builds the saved-payment-method port for one request through the
// request-scoped, unprivileged server client (the publishable key and the
// request's own cookie session): the client's own context, saved methods and
// the commands that record or remove one. Each function is called by its
// literal name exactly once; no privileged credential is used; every call is
// bounded in time and anything that fails or is too slow is reported as
// unreadable. The provider side (the hosted setup, the customer and the
// detach) is the Stripe payment-method adapter, whose answers are mapped to
// the use case's neutral ones here.

import { randomUUID } from "node:crypto";

import type {
  PaymentMethodPort,
  PaymentMethodProviderPort,
  PaymentMethodSources,
  ProviderAnswer,
} from "../../application/payment-methods.ts";
import type { ProviderResult } from "../../application/payments.ts";
import {
  rowsResultOf,
  UNREADABLE_ROWS,
  withinDeadline,
} from "../../application/professional-identity.ts";
import { CLIENT_INTAKE_SOURCES } from "../client/client-intake-adapter.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";
import { STRIPE_PROVIDER_CODE } from "../payments/stripe-provider.ts";
import { createPaymentMethodProvider } from "../payments/stripe-payment-methods.ts";

const answerOf = <T>(result: ProviderResult<T>): ProviderAnswer<T> =>
  result.kind === "ok"
    ? Object.freeze({ kind: "ok", value: result.value })
    : result.kind === "not_found"
      ? Object.freeze({ kind: "not_found" })
      : Object.freeze({ kind: "failed" });

export function createPaymentMethodProviderPort(
  provider = createPaymentMethodProvider(),
): PaymentMethodProviderPort | null {
  if (provider === null) {
    return null;
  }
  return Object.freeze({
    createCustomer: async (key: string) =>
      answerOf(await provider.createCustomer(key)),
    createSetupSession: async (customer: string, key: string) =>
      answerOf(await provider.createSetupSession(customer, key)),
    retrieveSetupSession: async (reference: string) =>
      answerOf(await provider.retrieveSetupSession(reference)),
    detachMethod: async (reference: string, key: string) =>
      answerOf(await provider.detachMethod(reference, key)),
  });
}

export function createPaymentMethodPort(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<PaymentMethodPort | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    const provider = { p_provider: STRIPE_PROVIDER_CODE };
    return Object.freeze({
      context: () =>
        withinDeadline(
          async () =>
            rowsResultOf(
              await client.rpc("client_payment_method_context", provider),
            ),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      methods: () =>
        withinDeadline(
          async () =>
            rowsResultOf(await client.rpc("client_saved_payment_methods")),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      recordCustomer: (reference: string) =>
        withinDeadline(
          async () => {
            const { data, error } = await client.rpc(
              "client_record_payment_customer",
              { ...provider, p_customer_ref: reference },
            );
            return error === null ? data : undefined;
          },
          undefined,
          deadlineMs,
        ),
      begin: (sessionReference: string, consent: string) =>
        withinDeadline(
          async () => {
            const { data, error } = await client.rpc(
              "client_begin_payment_method_setup",
              {
                ...provider,
                p_session_ref: sessionReference,
                p_consent_version: consent,
              },
            );
            return error === null ? data : undefined;
          },
          undefined,
          deadlineMs,
        ),
      complete: (
        sessionReference: string,
        card: {
          readonly reference: string;
          readonly brand: string;
          readonly last4: string;
          readonly expMonth: number;
          readonly expYear: number;
        },
      ) =>
        withinDeadline(
          async () => {
            const { data, error } = await client.rpc(
              "client_complete_payment_method_setup",
              {
                ...provider,
                p_session_ref: sessionReference,
                p_method_ref: card.reference,
                p_brand: card.brand,
                p_last4: card.last4,
                p_exp_month: card.expMonth,
                p_exp_year: card.expYear,
              },
            );
            return error === null ? data : undefined;
          },
          undefined,
          deadlineMs,
        ),
      close: (sessionReference: string) =>
        withinDeadline(
          async () => {
            const { data, error } = await client.rpc(
              "client_close_payment_method_setup",
              { ...provider, p_session_ref: sessionReference },
            );
            return error === null ? data : undefined;
          },
          undefined,
          deadlineMs,
        ),
      removalRef: (methodId: string) =>
        withinDeadline(
          async () =>
            rowsResultOf(
              await client.rpc("client_payment_method_removal_ref", {
                p_method_id: methodId,
              }),
            ),
          UNREADABLE_ROWS,
          deadlineMs,
        ),
      remove: (methodId: string) =>
        withinDeadline(
          async () => {
            const { data, error } = await client.rpc(
              "client_remove_saved_payment_method",
              { p_method_id: methodId },
            );
            return error === null ? data : undefined;
          },
          undefined,
          deadlineMs,
        ),
    });
  };
}

export const PAYMENT_METHOD_SOURCES: PaymentMethodSources = Object.freeze({
  port: createPaymentMethodPort(),
  provider: () => createPaymentMethodProviderPort(),
  newKey: () => randomUUID(),
  clientIntake: CLIENT_INTAKE_SOURCES,
});
