"use server";

// The booking panel's Continue (DEV-001 release 6, pass 17b; the owner's
// directive: Continue carries the exact selection straight to Review, signing
// in first when needed).
//
// It hands the submitted form and this request's trusted ports to the booking
// continuation use case, which checks every field once (the selection and
// the exact choice, rebuilt through the continuation's allow-list), and
// answers the page to open: sign-in for a visitor, the Review for a client
// (recording the selection first only when the client's legal matter is
// unambiguous, exactly as a confirmed sign-in does). Next.js accepts it only
// as a POST request and applies its Server Action origin checks; the
// previous state comes back from the browser and is never read. Nothing the
// browser sends chooses an identity or authority, and nothing here picks an
// attorney, a time or a price. A choice that leads nowhere writes one log
// line naming that outcome, with nothing the client submitted.

import { continueBooking } from "../../../../src/application/booking-continuation.ts";
import { DISCOVERY_SOURCES } from "../../../../src/infrastructure/discovery/discovery-adapter.ts";
import { logRequestEvent } from "../../../../src/infrastructure/observability/request-log.ts";
import type { BookingContinueState } from "../../../../src/presentation/booking-panel.tsx";

export async function continueBookingAction(
  _previous: BookingContinueState,
  formData: FormData,
): Promise<BookingContinueState> {
  const answer = await continueBooking(DISCOVERY_SOURCES, formData);
  if (answer.destination === null) {
    await logRequestEvent("warn", "discovery.action_not_completed", {
      operation: "continueBooking",
      outcome: "invalid",
    });
  }
  return { destination: answer.destination };
}
