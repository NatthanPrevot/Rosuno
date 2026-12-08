// The client's selectable new starts for a time change of one of their own
// Consultations (DEV-001 release 6 staging fixes, P3; the reschedule page's
// booking panel in "time-change" mode).
//
// GET only, first-party JSON at
// /client/consultations/<consultation>/reschedule/starts?from=<ISO instant>
// &to=<ISO instant> (a range of at most 32 days). It reads the database's
// client_time_change_starts as the request's own verified client (the
// attorney's starts for a time change with this Consultation excepted, less
// the current Booking's time and the client's other commitments; nothing for
// another client's Consultation, while a change is pending or while
// rescheduling is unavailable). It holds, books and stores nothing: the
// request decides everything again. A malformed request answers 400, an
// unreadable one 503; neither is ever cached.

import { resolveTimeChangeStarts } from "../../../../../../src/application/time-changes.ts";
import { CLIENT_TIME_CHANGE_SOURCES } from "../../../../../../src/infrastructure/consultations/time-change-adapter.ts";
import { logRequestEvent } from "../../../../../../src/infrastructure/observability/request-log.ts";

export const dynamic = "force-dynamic";

const HEADERS = Object.freeze({
  "Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
});

// One query value, exactly once.
function one(params: URLSearchParams, name: string): string | null {
  const values = params.getAll(name);
  return values.length === 1 ? values[0] : null;
}

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ readonly consultation: string }> },
): Promise<Response> {
  const { consultation } = await context.params;
  const params = new URL(request.url).searchParams;
  const view = await resolveTimeChangeStarts(
    CLIENT_TIME_CHANGE_SOURCES,
    consultation,
    one(params, "from"),
    one(params, "to"),
  );
  if (view.status === "invalid") {
    return new Response(JSON.stringify({ status: "invalid" }), {
      status: 400,
      headers: HEADERS,
    });
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "consultation.view_unavailable", {
      route: "/client/consultations/[consultation]/reschedule/starts",
      outcome: view.status,
    });
    return new Response(JSON.stringify({ status: "unavailable" }), {
      status: 503,
      headers: HEADERS,
    });
  }
  return new Response(
    JSON.stringify({
      status: "ready",
      starts: view.starts.map((start) => ({ start })),
    }),
    { status: 200, headers: HEADERS },
  );
}
