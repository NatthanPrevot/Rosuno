"use server";

// The client's own saved-payment-method actions (DEV-001; Payment methods).
//
// Each action hands the submitted form and this request's trusted port to the
// saved-payment-method use case; the database derives the client from the
// request's own session. Next.js accepts these only as POST requests and
// applies its Server Action origin checks. Adding a card first requires the
// client's explicit consent, then sends the client to the payment provider's
// hosted page (the one redirect, to an address the provider answered with);
// every other answer is a short state the form shows, never a provider message.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  removePaymentMethod,
  startPaymentMethodSetup,
  type PaymentMethodActionState,
} from "../../../../src/application/payment-methods.ts";
import { PAYMENT_METHOD_SOURCES } from "../../../../src/infrastructure/workspaces/payment-method-adapter.ts";

export type PaymentMethodFormState = Exclude<
  PaymentMethodActionState,
  { readonly status: "redirect" }
>;

export async function addPaymentMethodAction(
  _previous: PaymentMethodFormState,
  formData: FormData,
): Promise<PaymentMethodFormState> {
  const form = new FormData();
  form.set("consent", String(formData.get("consent") ?? ""));
  const state = await startPaymentMethodSetup(PAYMENT_METHOD_SOURCES, form);
  if (state.status === "redirect") {
    redirect(state.url);
  }
  return state;
}

export async function removePaymentMethodAction(
  _previous: PaymentMethodFormState,
  formData: FormData,
): Promise<PaymentMethodFormState> {
  const form = new FormData();
  form.set("method", String(formData.get("method") ?? ""));
  const state = await removePaymentMethod(PAYMENT_METHOD_SOURCES, form);
  if (state.status === "redirect") {
    return { status: "unavailable" };
  }
  if (state.status === "removed") {
    revalidatePath("/client/payments/methods");
  }
  return state;
}
