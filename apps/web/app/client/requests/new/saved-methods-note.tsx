// The client's saved cards named in the booking review (DEV-001; a server
// module the review draws).

import type { ReactNode } from "react";

import { resolvePaymentMethods } from "../../../../src/application/payment-methods.ts";
import { PAYMENT_METHOD_SOURCES } from "../../../../src/infrastructure/workspaces/payment-method-adapter.ts";
import { AppLink } from "../../../../src/presentation/app-link.tsx";
import { cardBrandLabel } from "../../../../src/presentation/card-labels.ts";

// DEV-001 (saved card at booking): the cards the client keeps with the
// payment provider, named so the client knows which will be offered on the
// secure payment page. The client chooses a card there and confirms the
// payment; nothing is charged from here and no card is entered again.
export async function SavedMethodsNote({ icon }: { readonly icon: ReactNode }) {
  const view = await resolvePaymentMethods(PAYMENT_METHOD_SOURCES);
  if (view.status !== "ready" || view.methods.length === 0) {
    return null;
  }
  return (
    <div className="row rz-rq-pay">
      {icon}
      <span className="xs subtle">
        {`Your saved ${view.methods.length === 1 ? "card" : "cards"} (${view.methods
          .map(
            (method) =>
              `${cardBrandLabel(method.brand)} ending ${method.last4}`,
          )
          .join(
            ", ",
          )}) will be offered on the payment page. Choose ${view.methods.length === 1 ? "it" : "one"} and confirm the payment; you won’t enter card details again. `}
        <AppLink className="link" href="/client/payments/methods">
          Manage saved cards
        </AppLink>
      </span>
    </div>
  );
}
