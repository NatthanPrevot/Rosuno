// Server-only Stripe adapter for saved payment methods (DEV-001; the owner's
// decision to include saved payment methods with secure provider-managed
// storage and explicit client consent).
//
// Card data never reaches Rosuno: the client enters a card on Stripe's hosted
// page (a Checkout Session in setup mode on the provider customer Rosuno keeps
// for the client), and Rosuno reads back only the references and display
// facts Stripe reports for the card (brand, last four digits, expiry). Same
// configuration, pinned API version, form encoding, bounded time and
// idempotency keys as the payment adapter (stripe-provider.ts); the same
// test-mode-only key; no key, card detail, provider message or raw payload is
// ever logged or returned. Nothing here charges a saved method.

import {
  isProviderReference,
  type ProviderResult,
} from "../../application/payments.ts";
import {
  errorKindOf,
  formEncode,
  readStripeApiConfiguration,
  STRIPE_API_ORIGIN,
  STRIPE_API_VERSION,
  STRIPE_CHECKOUT_ORIGIN,
  type FormParameters,
  type StripeTransport,
} from "./stripe-provider.ts";

export type SetupSessionView = {
  readonly reference: string;
  readonly status: "open" | "complete" | "expired";
  readonly url: string | null;
  readonly customerReference: string | null;
  // Present only when the setup completed with a card.
  readonly method: SavedCardView | null;
};

export type SavedCardView = {
  readonly reference: string;
  readonly brand: string;
  readonly last4: string;
  readonly expMonth: number;
  readonly expYear: number;
};

export type PaymentMethodProvider = {
  readonly createCustomer: (
    idempotencyKey: string,
  ) => Promise<ProviderResult<string>>;
  readonly createSetupSession: (
    customerReference: string,
    idempotencyKey: string,
  ) => Promise<ProviderResult<SetupSessionView>>;
  readonly retrieveSetupSession: (
    reference: string,
  ) => Promise<ProviderResult<SetupSessionView>>;
  readonly detachMethod: (
    reference: string,
    idempotencyKey: string,
  ) => Promise<ProviderResult<true>>;
};

const ID_PATH = /^[A-Za-z0-9_]{3,255}$/;
const TRANSIENT = Object.freeze({ kind: "transient" } as const);
const REJECTED = Object.freeze({ kind: "rejected" } as const);
const SETUP_STATUSES = Object.freeze(["open", "complete", "expired"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const brandOf = (value: unknown): string | null =>
  typeof value === "string" && /^[a-z][a-z0-9_]{0,31}$/.test(value)
    ? value
    : null;

function cardOf(value: unknown): SavedCardView | null {
  if (!isRecord(value) || value.object !== "payment_method") {
    return null;
  }
  const card = value.card;
  if (value.type !== "card" || !isRecord(card)) {
    return null;
  }
  const brand = brandOf(card.brand);
  if (
    !isProviderReference(value.id) ||
    brand === null ||
    typeof card.last4 !== "string" ||
    !/^[0-9]{4}$/.test(card.last4) ||
    !Number.isInteger(card.exp_month) ||
    (card.exp_month as number) < 1 ||
    (card.exp_month as number) > 12 ||
    !Number.isInteger(card.exp_year) ||
    (card.exp_year as number) < 2000 ||
    (card.exp_year as number) > 2200
  ) {
    return null;
  }
  return Object.freeze({
    reference: value.id,
    brand,
    last4: card.last4,
    expMonth: card.exp_month as number,
    expYear: card.exp_year as number,
  });
}

export function setupSessionOf(body: unknown): SetupSessionView | null {
  if (!isRecord(body) || body.object !== "checkout.session") {
    return null;
  }
  if (
    body.mode !== "setup" ||
    !isProviderReference(body.id) ||
    !SETUP_STATUSES.includes(body.status as string)
  ) {
    return null;
  }
  const customer = isRecord(body.customer) ? body.customer.id : body.customer;
  if (!(
    customer === null ||
    customer === undefined ||
    isProviderReference(customer)
  )) {
    return null;
  }
  const url = body.url;
  let method: SavedCardView | null = null;
  if (body.status === "complete") {
    const intent = body.setup_intent;
    if (
      !isRecord(intent) ||
      intent.object !== "setup_intent" ||
      intent.status !== "succeeded"
    ) {
      return null;
    }
    method = cardOf(intent.payment_method);
    if (method === null) {
      return null;
    }
  }
  return Object.freeze({
    reference: body.id,
    status: body.status as SetupSessionView["status"],
    url:
      typeof url === "string" && url.startsWith(STRIPE_CHECKOUT_ORIGIN)
        ? url
        : null,
    customerReference: (customer ?? null) as string | null,
    method,
  });
}

const customerIdOf = (body: unknown): string | null =>
  isRecord(body) && body.object === "customer" && isProviderReference(body.id)
    ? body.id
    : null;

const detachedOf = (body: unknown): true | null =>
  isRecord(body) && body.object === "payment_method" ? true : null;

export type PaymentMethodProviderOptions = {
  readonly environment?: Readonly<Record<string, string | undefined>>;
  // Test doubles only: the local simulated API origin and its transport.
  readonly apiOrigin?: string;
  readonly transport?: StripeTransport;
  readonly timeoutMs?: number;
};

// Builds the provider from the server configuration, or null when payments are
// unavailable.
export function createPaymentMethodProvider(
  options: PaymentMethodProviderOptions = {},
): PaymentMethodProvider | null {
  const configuration = readStripeApiConfiguration(options.environment);
  if (configuration === null) {
    return null;
  }
  const origin = options.apiOrigin ?? STRIPE_API_ORIGIN;
  const transport: StripeTransport = options.transport ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  async function call<T>(
    method: "GET" | "POST",
    path: string,
    read: (body: unknown) => T | null,
    parameters: FormParameters | null,
    idempotencyKey: string | null,
  ): Promise<ProviderResult<T>> {
    try {
      const headers: Record<string, string> = {
        authorization: `Bearer ${configuration!.secretKey}`,
        "stripe-version": STRIPE_API_VERSION,
      };
      if (method === "POST") {
        headers["content-type"] = "application/x-www-form-urlencoded";
        if (idempotencyKey !== null) {
          headers["idempotency-key"] = idempotencyKey;
        }
      }
      const response = await transport(`${origin}${path}`, {
        method,
        headers,
        body: method === "POST" ? formEncode(parameters ?? {}) : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      if (response.status === 200) {
        const value = read(body);
        return value === null
          ? TRANSIENT
          : Object.freeze({ kind: "ok", value });
      }
      return Object.freeze({ kind: errorKindOf(response.status, body) });
    } catch {
      return TRANSIENT;
    }
  }

  const returnUrl = `${configuration.origin}/client/payments/methods`;
  return Object.freeze({
    // No name, email or other personal detail is sent: the customer is an
    // anonymous holder of the client's saved methods.
    createCustomer: (idempotencyKey: string) =>
      call("POST", "/v1/customers", customerIdOf, {}, idempotencyKey),
    createSetupSession: (customerReference: string, idempotencyKey: string) =>
      ID_PATH.test(customerReference)
        ? call(
            "POST",
            "/v1/checkout/sessions",
            setupSessionOf,
            {
              mode: "setup",
              customer: customerReference,
              "payment_method_types[0]": "card",
              success_url: `${returnUrl}?methods=returned`,
              cancel_url: returnUrl,
            },
            idempotencyKey,
          )
        : Promise.resolve(REJECTED),
    retrieveSetupSession: (reference: string) =>
      ID_PATH.test(reference)
        ? call(
            "GET",
            `/v1/checkout/sessions/${reference}?expand%5B%5D=setup_intent.payment_method`,
            setupSessionOf,
            null,
            null,
          )
        : Promise.resolve(REJECTED),
    detachMethod: (reference: string, idempotencyKey: string) =>
      ID_PATH.test(reference)
        ? call(
            "POST",
            `/v1/payment_methods/${reference}/detach`,
            detachedOf,
            {},
            idempotencyKey,
          )
        : Promise.resolve(REJECTED),
  });
}
