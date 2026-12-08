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
//
// DEV-001 release 6 (pass 17a; the owner's directive: a pressed button never
// waits behind the presence): the presence asks for everything it needs in
// one call per tick (presenceTick), through one step-up gate: the incoming
// poll on every tick, the Talk Now heartbeat when its 30-second cadence is
// due or the page wakes, and the listing status when a page opened or after
// a change. The three reads run side by side, each through its own use case
// exactly as its own action did (this one action replaces the poll's, the
// heartbeat's and the listing status's own actions). The browser only names
// which reads are due and the one Request to follow; nothing else it sends
// is read.

import { revalidatePath } from "next/cache";

import {
  resolveListingStatus,
  type ListingStatusState,
} from "../../../src/application/attorney-listing.ts";
import {
  acceptAttorneyRequest,
  declineAttorneyRequest,
  resolveIncomingRequests,
  resolveWorkspaceStamp,
  type DecisionActionState,
  type IncomingView,
} from "../../../src/application/attorney-requests.ts";
import {
  observeScheduleSession,
  type HeartbeatState,
} from "../../../src/application/attorney-schedule.ts";
import { scheduleReadPathDrains } from "../../../src/infrastructure/jobs/read-path-drain.ts";
import { ATTORNEY_PROFESSIONAL_SOURCES } from "../../../src/infrastructure/professional/attorney-professional-adapter.ts";
import { ATTORNEY_REQUEST_SOURCES } from "../../../src/infrastructure/requests/attorney-request-adapter.ts";
import { ATTORNEY_SCHEDULE_SOURCES } from "../../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";
import {
  runTimeChangeCommand,
  type TimeChangeActionState,
} from "../../../src/application/time-changes.ts";
import { ATTORNEY_TIME_CHANGE_SOURCES } from "../../../src/infrastructure/consultations/time-change-adapter.ts";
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

// DEV-001 release 6 staging fixes (P3): the attorney's decision on a
// client's time change (accept with a full re-check, or decline), through
// the same gate. The form names the change and its decision (and the
// Consultation, for the refresh); the database decides that it is the
// attorney's own, still open, at aal2, and every consequence (an accepted
// change supersedes the Booking with a new confirmed one; the fee and the
// payment are unchanged). The decided change's Consultation page is
// refreshed too.
export async function decideTimeChangeAction(
  _previous: TimeChangeActionState,
  formData: FormData,
): Promise<TimeChangeActionState> {
  return gated(() =>
    runTimeChangeCommand(ATTORNEY_TIME_CHANGE_SOURCES, "decide", formData).then(
      (state) => {
        const consultation = formData.get("consultation");
        if (
          state.status === "outcome" &&
          typeof consultation === "string" &&
          /^[0-9a-f-]{36}$/.test(consultation)
        ) {
          revalidatePath(`/attorney/consultations/${consultation}`);
        }
        return state;
      },
    ),
  );
}

// DEV-001: the workspace presence's poll: the admitted stage, the Requests
// awaiting the attorney and, when named, one of the attorney's own Requests
// the alert follows. It changes nothing. DEV-001 release 6 (pass 17a): with
// the heartbeat and the listing status when they are due, in one call.
export type PresenceAnswer = {
  readonly status: "ready";
  readonly incoming: IncomingView;
  // Asked only when due (null otherwise).
  readonly heartbeat: HeartbeatState | null;
  readonly listing: ListingStatusState | null;
  // DEV-001 performance pass: the attorney's workspace stamp (null when
  // unreadable); the listing pages refresh when it changes.
  readonly stamp: string | null;
};

// Only these three values of what the browser sends are read, strictly.
async function presenceAnswerOf(ask: unknown): Promise<PresenceAnswer> {
  // DEV-001 release 6 (pass 18b): a stepped-up attorney's poll (this runs
  // only after the gate) also schedules the general backlog of due jobs (a
  // Talk Now expiry's release and notifications among them), drained after
  // the answer, bounded and throttled per server process, so time-based work
  // runs without a hosted scheduler.
  await scheduleReadPathDrains();
  const fields =
    ask !== null && typeof ask === "object"
      ? (ask as Readonly<Record<string, unknown>>)
      : {};
  const watching = typeof fields.watching === "string" ? fields.watching : null;
  const [incoming, heartbeat, listing, stamp] = await Promise.all([
    resolveIncomingRequests(ATTORNEY_REQUEST_SOURCES, watching),
    fields.heartbeat === true
      ? observeScheduleSession(ATTORNEY_SCHEDULE_SOURCES)
      : null,
    fields.listing === true
      ? resolveListingStatus(ATTORNEY_PROFESSIONAL_SOURCES)
      : null,
    resolveWorkspaceStamp(ATTORNEY_REQUEST_SOURCES),
  ]);
  const state: PresenceAnswer = Object.freeze({
    status: "ready",
    incoming,
    heartbeat,
    listing,
    stamp,
  });
  return state;
}

export async function presenceTick(
  ask: unknown,
): Promise<PresenceAnswer | Refusal> {
  return gated(() => presenceAnswerOf(ask));
}
