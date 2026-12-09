// A client's saved payment methods (DEV-001; the design's client "Payment
// methods", included in the MVP with secure provider-managed storage and the
// client's explicit consent).
//
// Provider-neutral. Card data never reaches Rosuno: the client enters a card
// on the provider's hosted page, and Rosuno keeps only the provider's
// references and the display facts the provider reports (brand, last four
// digits, expiry). The client's consent is recorded, with its text's version,
// before the hosted page is opened. A client keeps at most five cards; removing
// one detaches it at the provider first, and only then is it marked removed. A
// saved method is stored for the client's convenience and is never charged by
// anything here. The database derives the client from the request's own
// session; everything is read strictly as it answers, and anything else is
// "unavailable", never invented.

import { verifiedClientOf, type ClientIntakeSources } from "./client-intake.ts";
import {
  attempt,
  portFrom,
  rowsOf,
  type RowsResult,
} from "./professional-identity.ts";
import {
  isTimestamp,
  isUuid,
  readExact,
  readRows,
} from "./professional-records.ts";

export const MAX_SAVED_PAYMENT_METHODS = 5;
// The version code of the consent text the form shows; recorded with the
// consent. A change of the text changes the code.
export const PAYMENT_METHOD_CONSENT_VERSION = "pm-consent-1";

export type SavedCardFacts = {
  readonly reference: string;
  readonly brand: string;
  readonly last4: string;
  readonly expMonth: number;
  readonly expYear: number;
};

export type SetupSessionFacts = {
  readonly reference: string;
  readonly status: "open" | "complete" | "expired";
  readonly url: string | null;
  readonly customerReference: string | null;
  readonly method: SavedCardFacts | null;
};

export type ProviderAnswer<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "not_found" }
  | { readonly kind: "failed" };

export type PaymentMethodProviderPort = {
  readonly createCustomer: (
    idempotencyKey: string,
  ) => Promise<ProviderAnswer<string>>;
  readonly createSetupSession: (
    customerReference: string,
    idempotencyKey: string,
  ) => Promise<ProviderAnswer<SetupSessionFacts>>;
  readonly retrieveSetupSession: (
    reference: string,
  ) => Promise<ProviderAnswer<SetupSessionFacts>>;
  readonly detachMethod: (
    reference: string,
    idempotencyKey: string,
  ) => Promise<ProviderAnswer<true>>;
};

export type PaymentMethodPort = {
  // client_payment_method_context(provider)
  readonly context: () => Promise<RowsResult>;
  // client_saved_payment_methods()
  readonly methods: () => Promise<RowsResult>;
  // client_record_payment_customer(provider, ref): the reference now held.
  readonly recordCustomer: (reference: string) => Promise<unknown>;
  // client_begin_payment_method_setup(provider, session, consent version)
  readonly begin: (
    sessionReference: string,
    consent: string,
  ) => Promise<unknown>;
  // client_complete_payment_method_setup(...)
  readonly complete: (
    sessionReference: string,
    card: SavedCardFacts,
  ) => Promise<unknown>;
  // client_close_payment_method_setup(provider, session)
  readonly close: (sessionReference: string) => Promise<unknown>;
  // client_payment_method_removal_ref(method): the provider reference of the
  // caller's own active method, or null.
  readonly removalRef: (methodId: string) => Promise<RowsResult>;
  // client_remove_saved_payment_method(method)
  readonly remove: (methodId: string) => Promise<unknown>;
};

export type PaymentMethodSources = {
  readonly port: () => Promise<PaymentMethodPort | null>;
  // Null when payments are unavailable (no test-mode key configured).
  readonly provider: () => PaymentMethodProviderPort | null;
  readonly newKey: () => string;
  readonly clientIntake: ClientIntakeSources;
};

export const METHOD_COLUMNS = Object.freeze([
  "id",
  "brand",
  "last4",
  "exp_month",
  "exp_year",
  "saved_at",
]);
const CONTEXT_COLUMNS = Object.freeze([
  "customer_ref",
  "pending_session_ref",
  "active_methods",
]);

export type SavedMethod = {
  readonly id: string;
  readonly brand: string;
  readonly last4: string;
  readonly expMonth: number;
  readonly expYear: number;
  readonly savedAt: string;
};

const BRAND = /^[a-z][a-z0-9_]{0,31}$/;
const LAST4 = /^[0-9]{4}$/;
const REFERENCE = /^[A-Za-z0-9_]{3,255}$/;

function readMethod(row: unknown): SavedMethod | null {
  const f = readExact(row, METHOD_COLUMNS);
  const id = f?.get("id");
  const brand = f?.get("brand");
  const last4 = f?.get("last4");
  const month = f?.get("exp_month");
  const year = f?.get("exp_year");
  const savedAt = f?.get("saved_at");
  if (
    !isUuid(id) ||
    typeof brand !== "string" ||
    !BRAND.test(brand) ||
    typeof last4 !== "string" ||
    !LAST4.test(last4) ||
    !Number.isInteger(month) ||
    (month as number) < 1 ||
    (month as number) > 12 ||
    !Number.isInteger(year) ||
    (year as number) < 2000 ||
    (year as number) > 2200 ||
    !isTimestamp(savedAt)
  ) {
    return null;
  }
  return Object.freeze({
    id,
    brand,
    last4,
    expMonth: month as number,
    expYear: year as number,
    savedAt,
  });
}

type Context = {
  readonly customerRef: string | null;
  readonly pendingSessionRef: string | null;
  readonly active: number;
};

function readContext(rows: readonly unknown[] | null): Context | null {
  if (rows === null || rows.length !== 1) {
    return null;
  }
  const f = readExact(rows[0], CONTEXT_COLUMNS);
  const customer = f?.get("customer_ref");
  const pending = f?.get("pending_session_ref");
  const active = f?.get("active_methods");
  const ref = (v: unknown) =>
    v === null ? null : typeof v === "string" && REFERENCE.test(v) ? v : false;
  const customerRef = ref(customer);
  const pendingSessionRef = ref(pending);
  if (
    f === null ||
    customerRef === false ||
    pendingSessionRef === false ||
    !Number.isInteger(active) ||
    (active as number) < 0 ||
    (active as number) > MAX_SAVED_PAYMENT_METHODS
  ) {
    return null;
  }
  return Object.freeze({
    customerRef,
    pendingSessionRef,
    active: active as number,
  });
}

const UNAVAILABLE = Object.freeze({ status: "unavailable" } as const);
const DENIED = Object.freeze({ status: "denied" } as const);
const SIGN_IN = Object.freeze({ status: "sign-in-required" } as const);

export type PaymentMethodsView =
  | {
      readonly status: "ready";
      readonly methods: readonly SavedMethod[];
      // Whether a card can be added now (provider configured, under the cap).
      readonly canAdd: boolean;
      readonly providerAvailable: boolean;
    }
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" };

export async function resolvePaymentMethods(
  sources: PaymentMethodSources,
): Promise<PaymentMethodsView> {
  try {
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return client.status === "sign-in-required"
        ? SIGN_IN
        : client.status === "denied"
          ? DENIED
          : UNAVAILABLE;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(() => port.methods()));
    if (rows === null || rows.length > MAX_SAVED_PAYMENT_METHODS) {
      return UNAVAILABLE;
    }
    const methods = readRows(rows, readMethod);
    if (methods === null) {
      return UNAVAILABLE;
    }
    const providerAvailable = sources.provider() !== null;
    return Object.freeze({
      status: "ready",
      methods: Object.freeze(methods),
      providerAvailable,
      canAdd: providerAvailable && methods.length < MAX_SAVED_PAYMENT_METHODS,
    });
  } catch {
    return UNAVAILABLE;
  }
}

export type PaymentMethodActionState =
  | { readonly status: "idle" }
  | { readonly status: "redirect"; readonly url: string }
  | {
      readonly status:
        | "added"
        | "removed"
        | "pending"
        | "none"
        | "consent-required"
        | "limit"
        | "invalid"
        | "denied"
        | "unavailable";
    };

const state = (
  status: Exclude<PaymentMethodActionState["status"], "redirect">,
) => Object.freeze({ status }) as PaymentMethodActionState;

// Starts the hosted setup after the client's explicit consent: the consent
// field must be the one value the form submits, the provider customer is
// created once, and the consent is recorded before the hosted page opens.
export async function startPaymentMethodSetup(
  sources: PaymentMethodSources,
  form: FormData,
): Promise<PaymentMethodActionState> {
  try {
    if (form.get("consent") !== "yes") {
      return state("consent-required");
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return client.status === "denied"
        ? state("denied")
        : state("unavailable");
    }
    const port = await portFrom(sources.port);
    const provider = sources.provider();
    if (port === null || provider === null) {
      return state("unavailable");
    }
    const context = readContext(rowsOf(await attempt(() => port.context())));
    if (context === null) {
      return state("unavailable");
    }
    if (context.active >= MAX_SAVED_PAYMENT_METHODS) {
      return state("limit");
    }
    let customer = context.customerRef;
    if (customer === null) {
      const created = await provider.createCustomer(
        `rosuno-pm-customer-${client.clientId}`,
      );
      if (created.kind !== "ok") {
        return state("unavailable");
      }
      const held = await attempt(() => port.recordCustomer(created.value));
      if (typeof held !== "string" || !REFERENCE.test(held)) {
        return state("unavailable");
      }
      customer = held;
    }
    const session = await provider.createSetupSession(
      customer,
      `rosuno-pm-setup-${sources.newKey()}`,
    );
    if (
      session.kind !== "ok" ||
      session.value.url === null ||
      session.value.status !== "open"
    ) {
      return state("unavailable");
    }
    const begun = await attempt(() =>
      port.begin(session.value.reference, PAYMENT_METHOD_CONSENT_VERSION),
    );
    if (begun === "limit") {
      return state("limit");
    }
    return begun === "started"
      ? Object.freeze({ status: "redirect", url: session.value.url })
      : state("unavailable");
  } catch {
    return state("unavailable");
  }
}

// After the client returns from the hosted page: records the card the provider
// reports for the client's own pending setup, closes a setup that ended
// without one, and leaves an open one alone.
export async function finishPaymentMethodSetup(
  sources: PaymentMethodSources,
): Promise<PaymentMethodActionState> {
  try {
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return client.status === "denied"
        ? state("denied")
        : state("unavailable");
    }
    const port = await portFrom(sources.port);
    const provider = sources.provider();
    if (port === null || provider === null) {
      return state("unavailable");
    }
    const context = readContext(rowsOf(await attempt(() => port.context())));
    if (context === null) {
      return state("unavailable");
    }
    if (context.pendingSessionRef === null) {
      return state("none");
    }
    const read = await provider.retrieveSetupSession(context.pendingSessionRef);
    if (read.kind === "not_found") {
      await attempt(() => port.close(context.pendingSessionRef as string));
      return state("none");
    }
    if (read.kind !== "ok") {
      return state("unavailable");
    }
    const session = read.value;
    if (
      session.reference !== context.pendingSessionRef ||
      session.customerReference === null ||
      session.customerReference !== context.customerRef
    ) {
      return state("unavailable");
    }
    if (session.status === "open") {
      return state("pending");
    }
    if (session.status === "expired" || session.method === null) {
      await attempt(() => port.close(session.reference));
      return state("none");
    }
    const outcome = await attempt(() =>
      port.complete(session.reference, session.method as SavedCardFacts),
    );
    if (outcome === "limit") {
      await provider.detachMethod(
        session.method.reference,
        `rosuno-pm-detach-${session.method.reference}`,
      );
      return state("limit");
    }
    return outcome === "added" || outcome === "unchanged"
      ? state("added")
      : state("unavailable");
  } catch {
    return state("unavailable");
  }
}

// Removes one of the client's own saved cards: detached at the provider first
// (a method the provider no longer has counts as detached), then marked
// removed. If the provider cannot be reached the card stays, and the client can
// try again.
export async function removePaymentMethod(
  sources: PaymentMethodSources,
  form: FormData,
): Promise<PaymentMethodActionState> {
  try {
    const id = form.get("method");
    if (!isUuid(id)) {
      return state("invalid");
    }
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return client.status === "denied"
        ? state("denied")
        : state("unavailable");
    }
    const port = await portFrom(sources.port);
    const provider = sources.provider();
    if (port === null || provider === null) {
      return state("unavailable");
    }
    const rows = rowsOf(await attempt(() => port.removalRef(id)));
    if (rows === null || rows.length > 1) {
      return state("unavailable");
    }
    if (rows.length === 0) {
      return state("invalid");
    }
    const reference = readExact(rows[0], ["provider_code", "method_ref"])?.get(
      "method_ref",
    );
    if (typeof reference !== "string" || !REFERENCE.test(reference)) {
      return state("unavailable");
    }
    const detached = await provider.detachMethod(
      reference,
      `rosuno-pm-detach-${id}`,
    );
    if (detached.kind !== "ok" && detached.kind !== "not_found") {
      return state("unavailable");
    }
    const outcome = await attempt(() => port.remove(id));
    return outcome === "removed" || outcome === "unchanged"
      ? state("removed")
      : state("unavailable");
  } catch {
    return state("unavailable");
  }
}
