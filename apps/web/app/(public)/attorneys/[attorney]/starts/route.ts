// A listed attorney's bookable start times for one offer (DEV-001 release 6,
// pass 17b; the owner's directive: the booking panel's calendar, date and
// available-time selection from real authorized data).
//
// GET only, first-party JSON for the profile's booking panel, at
// /attorneys/<attorney>/starts?jurisdiction=<id>&option=<modality-duration>
// &from=<ISO instant>&to=<ISO instant> (a range of at most 32 days). It reads
// the database's public start times (public_attorney_booking_starts through
// the discovery use case, as the visitor: anon or their own session), which
// answer the starts request creation would accept now by its own rules and
// nothing for an attorney who is not listed, an offer that is not priced or
// an unknown id. It holds, books and stores nothing: the Review page and the
// request creation decide everything again. A malformed request answers 400,
// an unreadable one 503; neither is ever cached.

import { resolveBookingStarts } from "../../../../../src/application/discovery.ts";
import { DISCOVERY_SOURCES } from "../../../../../src/infrastructure/discovery/discovery-adapter.ts";
import { logRequestEvent } from "../../../../../src/infrastructure/observability/request-log.ts";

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
  context: { readonly params: Promise<{ readonly attorney: string }> },
): Promise<Response> {
  const { attorney } = await context.params;
  const params = new URL(request.url).searchParams;
  const view = await resolveBookingStarts(
    DISCOVERY_SOURCES,
    attorney,
    one(params, "jurisdiction"),
    one(params, "option"),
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
    await logRequestEvent("warn", "discovery.view_unavailable", {
      route: "/attorneys/[attorney]/starts",
      outcome: view.status,
    });
    return new Response(JSON.stringify({ status: "unavailable" }), {
      status: 503,
      headers: HEADERS,
    });
  }
  return new Response(
    JSON.stringify({ status: "ready", starts: view.starts }),
    { status: 200, headers: HEADERS },
  );
}
