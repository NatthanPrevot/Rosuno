"use server";

// Attorney request decision server actions (MVP-001 S8).
//
// Each action first asks the step-up gate (MVP-001 S2); a session that is not
// stepped up gets one fixed refusal and nothing is handed to the use case.
// Otherwise it hands the submitted form and this request's trusted ports to
// the application boundary, which re-establishes the attorney principal on
// the server, checks the environment binding and calls one database function
// through the request's own session; the database decides again (the
// attorney's own offered Request, aal2, expiry, fresh evaluations and every
// consequence). Next.js accepts these only as POST requests and applies its
// Server Action origin checks. The previous state comes back from the browser
// and is never read. A submitted id only names which of the attorney's own
// Requests the decision concerns; the database checks that ownership itself.
//
// DEV-001: after a decision the decided Request's own page, the Overview, the
// Consultation list and the week view are refreshed too, so the request page
// shows the Consultation at once (the accepted Request leaves the queue and
// its Consultation appears). The workspace presence asks, through the same
// gate, for the Requests awaiting the attorney (the incoming-request alert on
// every attorney page); it may name one of the attorney's own Requests to
// follow after deciding it in the alert, and the database checks that
// ownership itself.

import { revalidatePath } from "next/cache";

import {
  acceptAttorneyRequest,
  declineAttorneyRequest,
  resolveIncomingRequests,
  type DecisionActionState,
  type IncomingView,
} from "../../../src/application/attorney-requests.ts";
import { ATTORNEY_REQUEST_SOURCES } from "../../../src/infrastructure/requests/attorney-request-adapter.ts";
import { stepUpRefusal } from "../../account/gate.ts";

type Refusal = NonNullable<Awaited<ReturnType<typeof stepUpRefusal>>>;

async function gated<State extends { readonly status: string }>(
  operation: () => Promise<State>,
): Promise<State | Refusal> {
  const refusal = await stepUpRefusal("attorney");
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation();
  // The queue and the pages that show a decided Request's consequences are
  // refreshed.
  if (state.status === "outcome") {
    revalidatePath("/attorney/requests");
    revalidatePath("/attorney/dashboard");
    revalidatePath("/attorney/consultations");
    revalidatePath("/attorney/schedule/week");
  }
  return state;
}

// The decided Request's own page, named only by its checked id.
function refreshed(
  formData: FormData,
  state: DecisionActionState,
): DecisionActionState {
  const request = formData.get("request");
  if (
    state.status === "outcome" &&
    typeof request === "string" &&
    /^[0-9a-f-]{36}$/.test(request)
  ) {
    revalidatePath(`/attorney/requests/${request}`);
  }
  return state;
}

export async function acceptRequestAction(
  _previous: DecisionActionState,
  formData: FormData,
): Promise<DecisionActionState> {
  return gated(() =>
    acceptAttorneyRequest(ATTORNEY_REQUEST_SOURCES, formData).then((state) =>
      refreshed(formData, state),
    ),
  );
}

export async function declineRequestAction(
  _previous: DecisionActionState,
  formData: FormData,
): Promise<DecisionActionState> {
  return gated(() =>
    declineAttorneyRequest(ATTORNEY_REQUEST_SOURCES, formData).then((state) =>
      refreshed(formData, state),
    ),
  );
}

// DEV-001: the workspace presence's poll: the admitted stage, the Requests
// awaiting the attorney and, when named, one of the attorney's own Requests
// the alert follows. It changes nothing.
export async function pollIncomingAction(
  watching: string | null,
): Promise<IncomingView> {
  return gated(() =>
    resolveIncomingRequests(ATTORNEY_REQUEST_SOURCES, watching),
  );
}
