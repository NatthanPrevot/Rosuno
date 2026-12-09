// The client's Payment methods (DEV-001; Client.dc.html Settings "Payment
// methods", opened from the Payments page). Cards the client keeps with the
// payment provider for later, each with its brand, last four digits and
// expiry; adding one needs the client's explicit consent and happens on the
// provider's hosted page (card details are never entered here or stored by
// Rosuno); removing one detaches it at the provider.
//
// Access belongs to each request on the server: a visitor is asked to sign in,
// any other kind of account is told this page is for clients. Returning from
// the hosted page records the card the provider reports. Never indexed.

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  finishPaymentMethodSetup,
  MAX_SAVED_PAYMENT_METHODS,
  resolvePaymentMethods,
} from "../../../../src/application/payment-methods.ts";
import { getShellView } from "../../../../src/application/shell.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../../src/infrastructure/identity/server-session-source.ts";
import { logRequestEvent } from "../../../../src/infrastructure/observability/request-log.ts";
import { PAYMENT_METHOD_SOURCES } from "../../../../src/infrastructure/workspaces/payment-method-adapter.ts";
import {
  ClientAccount,
  ClientGate,
} from "../../../../src/presentation/client-account.tsx";
import { Alert, AppLink } from "../../../../src/presentation/design-system.tsx";
import { SitePage } from "../../../../src/presentation/site-chrome.tsx";
import { StrokeIcon } from "../../../../src/presentation/stroke-icon.tsx";
import { signOut } from "../../../sign-in/actions.ts";
import { AddPaymentMethodForm, RemovePaymentMethodForm } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Payment methods",
  robots: { index: false, follow: false },
};

type Query = Readonly<Record<string, string | string[] | undefined>>;

const NOTES: Readonly<
  Record<string, { tone: "success" | "warning" | "error"; text: string }>
> = Object.freeze({
  added: { tone: "success", text: "Your card was saved." },
  removed: { tone: "success", text: "Your card was removed." },
  pending: {
    tone: "warning",
    text: "Your card isn’t saved yet. Finish on the payment provider’s page, or start again.",
  },
  none: { tone: "warning", text: "No card was added." },
  limit: {
    tone: "warning",
    text: `You can keep up to ${MAX_SAVED_PAYMENT_METHODS} cards. Remove one to add another.`,
  },
  unavailable: {
    tone: "error",
    text: "That didn’t work. Please try again.",
  },
});

const BRANDS: Readonly<Record<string, string>> = Object.freeze({
  visa: "Visa",
  mastercard: "Mastercard",
  amex: "American Express",
  discover: "Discover",
  diners: "Diners Club",
  jcb: "JCB",
  unionpay: "UnionPay",
});

const brandName = (brand: string) =>
  BRANDS[brand] ??
  brand.charAt(0).toUpperCase() + brand.slice(1).replaceAll("_", " ");

const expiry = (month: number, year: number) =>
  `${String(month).padStart(2, "0")}/${String(year % 100).padStart(2, "0")}`;

export default async function ClientPaymentMethodsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Query>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const query = await searchParams;
  const returned = query.methods === "returned";
  const finished = returned
    ? await finishPaymentMethodSetup(PAYMENT_METHOD_SOURCES)
    : null;
  const code =
    finished !== null && finished.status !== "idle" ? finished.status : null;
  const note = code !== null && Object.hasOwn(NOTES, code) ? NOTES[code] : null;
  const view = await resolvePaymentMethods(PAYMENT_METHOD_SOURCES);
  if (view.status === "sign-in-required") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Sign in to continue">
          <p className="sm muted">
            Your payment methods are available only to their signed-in client.
          </p>
          <AppLink
            className="btn btn-ink"
            href="/sign-in?continuation=%2Fclient%2Fpayments%2Fmethods"
          >
            Sign in
          </AppLink>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status === "denied") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Payment methods">
          <Alert tone="warning" title="Not available" role="status">
            Payment methods are part of a client account.
          </Alert>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "payment_methods.view_unavailable", {
      route: "/client/payments/methods",
      outcome: view.status,
    });
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientAccount area="payments" heading="Payment methods">
          <Alert tone="error" title="Something went wrong" role="alert">
            Your payment methods could not be shown right now. Please try again
            later.
          </Alert>
        </ClientAccount>
      </SitePage>
    );
  }
  return (
    <SitePage session={shell.session} signOut={signOut}>
      <ClientAccount area="payments" heading="Payment methods">
        <p className="cx-sd l-mt6-mw640">
          Keep a card with our payment provider so it is ready for a future
          consultation. Card details are entered on the provider’s secure page
          and are never stored by Rosuno.
        </p>
        {note === null ? null : (
          <Alert
            tone={note.tone}
            title={note.tone === "success" ? "Done" : "Payment methods"}
            role="status"
          >
            {note.text}
          </Alert>
        )}
        <div className="cx-pms">
          {view.methods.map((method) => {
            const label = `${brandName(method.brand)} ending in ${method.last4}`;
            return (
              <div className="cx-pm" key={method.id}>
                <span className="cx-pmic" aria-hidden="true">
                  <StrokeIcon
                    size={20}
                    strokeWidth="1.7"
                    shapes={[
                      {
                        d: "M5.5 7.5h13a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z",
                      },
                      { d: "M3.5 11h17M7.5 15.5h3" },
                    ]}
                  />
                </span>
                <div className="l-minw0">
                  <p className="cx-st">
                    <span>{label}</span>
                  </p>
                  <p className="cx-sd">
                    {`Expires ${expiry(method.expMonth, method.expYear)}`}
                  </p>
                </div>
                <div className="cx-pmacts">
                  <details>
                    <summary className="btn btn-line btn-sm">Remove</summary>
                    <RemovePaymentMethodForm
                      methodId={method.id}
                      label={label}
                    />
                  </details>
                </div>
              </div>
            );
          })}
          {view.methods.length === 0 ? (
            <p className="cx-sd l-p18-0">No saved payment methods.</p>
          ) : null}
        </div>
        {view.providerAvailable ? (
          view.canAdd ? (
            <AddPaymentMethodForm />
          ) : (
            <p className="cx-note l-mt14">
              {`You keep ${MAX_SAVED_PAYMENT_METHODS} cards, the most allowed. Remove one to add another.`}
            </p>
          )
        ) : (
          <p className="cx-note l-mt14">
            Saving a card isn’t available right now.
          </p>
        )}
        <p className="cx-note l-mt14">
          A saved card is only kept for you. When you book, you still pay on the
          provider’s page as before.
        </p>
        <AppLink className="btn btn-line btn-sm l-mt16" href="/client/payments">
          Back to payments
        </AppLink>
      </ClientAccount>
    </SitePage>
  );
}
