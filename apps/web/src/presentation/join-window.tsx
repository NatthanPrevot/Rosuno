// The design's Join on a consultation row (DEV-001 pass 10; PASS3 N-C5 and
// §1.5; the dashboard's "Next up" pattern of pass 3).
//
// Presentation only, from the row's own server read: once the server reports
// the Consultation ready (its window open, the database's own ready_due
// flag) or live, "Join" links to the consultation page's room; before that,
// a disabled "Join" is described by "Join opens at {opens_at}" in the
// viewer's zone (or "Join opens when the room opens" without the window's
// timing). The consultation page and the database decide everything again.

import { AppLink } from "./app-link.tsx";
import { LocalTime } from "./local-time.tsx";

export function JoinAction({
  id,
  href,
  active,
  opensAt,
}: {
  // The row's own id, for the note's id.
  readonly id: string;
  // The consultation page (the room anchor is added here).
  readonly href: string;
  // Whether the server reports the Consultation ready or live.
  readonly active: boolean;
  readonly opensAt: string | null;
}) {
  if (active) {
    return (
      <AppLink className="btn btn-ink btn-sm" href={`${href}#room`}>
        Join
      </AppLink>
    );
  }
  return (
    <>
      <button
        className="btn btn-ink btn-sm"
        type="button"
        disabled
        aria-describedby={`join-opens-${id}`}
      >
        Join
      </button>
      <span className="xs subtle rz-join-note" id={`join-opens-${id}`}>
        {opensAt === null ? (
          "Join opens when the room opens"
        ) : (
          <>
            {"Join opens at "}
            <LocalTime at={opensAt} style="day-time" />
          </>
        )}
      </span>
    </>
  );
}
