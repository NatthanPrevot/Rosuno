// Server-only payment job wiring (MVP-001 S7; Packet S7 "outbound
// reliability"; MBS section 21; IMP section 23).
//
// Joins the provider-neutral payment job handlers to their three trusted
// inputs: the server-only Stripe adapter (built from the server
// configuration for every attempt; absent configuration makes the attempt
// fail and the S2 protocol retry it, never a fallback), the server-only
// payment recording port (built only from the verified project binding, in
// the one module that reads the privileged credential), and the server
// clock. The operational job worker registers these handlers.

import {
  createPaymentJobHandlers,
  PAYMENT_JOB_TYPES,
} from "../../application/payments.ts";
import { createPaymentRecorder } from "../identity/registration-provisioning.ts";
import { logRequestEvent } from "../observability/request-log.ts";
import {
  createStripeProvider,
  PAYMENT_METHOD_FAMILIES_SETTING,
  readStripeApiConfiguration,
} from "./stripe-provider.ts";

export { PAYMENT_JOB_TYPES };

// DEV-001 release 6 staging fixes (review L1): with malformed payment method
// families the provider refuses only new Checkout Sessions (capture,
// release, refund and reconciliation keep working); each refused one is
// logged with the setting's name, never its value, and the job retries
// (escalated once its attempts are used up).
async function paymentProvider() {
  const provider = createStripeProvider();
  if (
    provider === null ||
    readStripeApiConfiguration()?.paymentMethodTypes !== null
  ) {
    return provider;
  }
  return Object.freeze({
    ...provider,
    createCheckout: async (
      ...call: Parameters<typeof provider.createCheckout>
    ) => {
      await logRequestEvent("error", "payments.checkout_refused", {
        operation: PAYMENT_METHOD_FAMILIES_SETTING,
        outcome: "payment_method_families_invalid",
        failureKind: "configuration",
      });
      return provider.createCheckout(...call);
    },
  });
}

export const PAYMENT_JOB_HANDLERS = createPaymentJobHandlers(
  Object.freeze({
    provider: paymentProvider,
    recorder: () => createPaymentRecorder(),
    clock: () => Date.now(),
  }),
);
