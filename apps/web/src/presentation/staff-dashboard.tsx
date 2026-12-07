// The staff dashboard's parts (DEV-001 pass 6, PASS6-SPEC §3.4; the owner's
// UI/UX design, Staff.dc.html, the Dashboard): a headline figure's note, the
// "Needs attention" and upcoming consultation rows, the "not available right
// now" state and the quiet Finance card.
//
// Presentation only, rendered from what the page supplies: identifiers,
// codes, counts and times, never a participant's identity (owner decision
// D5) and never a business figure (D-A2). Times are the viewer's own zone
// after hydration (LocalTime); the time left counts down to the server's
// deadline from the server's clock reading (display only: the server
// decides every expiry). No form, no inline style, nothing stored or sent.

import type { ScheduleItem } from "../application/staff-dashboard.ts";
import { AppLink } from "./app-link.tsx";
import { Countdown } from "./countdown.tsx";
import { LocalTime } from "./local-time.tsx";
import { durationText, modalityText } from "./request-labels.ts";
import type { AttentionRow, Tile } from "./staff-dashboard-view.ts";
import { UpcomingNote } from "./staff-schedule-ribbon.tsx";
import { Empty, Pill } from "./staff-workspace.tsx";

const URGENT_MS = 3 * 60 * 60 * 1000;

// The dashboard's lead: when the figures were read, and their scope.
export function AsOf({ at }: { readonly at: string }) {
  return (
    <p>
      As of <LocalTime at={at} style="day-time" />. Every figure counts only the
      jurisdictions your grants cover.
    </p>
  );
}

export function NotAvailable() {
  return (
    <Empty
      small
      title="Not available right now"
      note="These figures could not be read. Try again shortly."
    />
  );
}

export function TileNoteText({
  tile,
  now,
}: {
  readonly tile: Tile;
  readonly now: string;
}) {
  const note = tile.note;
  if (note.kind === "text") {
    return <>{note.text}</>;
  }
  if (note.kind === "upcoming") {
    return <UpcomingNote starts={note.starts} now={now} />;
  }
  return note.at === null ? (
    <>No deadline recorded</>
  ) : (
    <>
      Next deadline <LocalTime at={note.at} style="day-time" />
    </>
  );
}

// "{jurisdiction} · for <day-time> · {duration} {modality}"
function requestLine(item: ScheduleItem, jurisdiction: string | null) {
  const offer = [
    item.durationMinutes === null ? null : durationText(item.durationMinutes),
    modalityText(item.modality).toLowerCase(),
  ]
    .filter((part) => part !== null)
    .join(" ");
  return (
    <>
      {jurisdiction === null ? null : `${jurisdiction} · `}
      {item.startsAt === null ? (
        "as soon as possible · "
      ) : (
        <>
          for <LocalTime at={item.startsAt} style="day-time" />
          {" · "}
        </>
      )}
      {offer}
    </>
  );
}

export function AttentionItem({
  row,
  names,
  now,
}: {
  readonly row: AttentionRow;
  readonly names: (id: string) => string | null;
  readonly now: number;
}) {
  if (row.kind === "outcomes") {
    return (
      <li>
        <AppLink className="st-nai" href="/staff/consultations">
          <span className="st-nat">
            <span className="st-nat1">Outcome can be recorded</span>
            <span className="st-nas">
              Consultations whose outcome window is open
            </span>
          </span>
          <span className="st-due">
            <b className="num">{row.count}</b>
            <span>waiting</span>
          </span>
        </AppLink>
      </li>
    );
  }
  const item = row.item;
  if (row.kind === "live") {
    return (
      <li>
        <AppLink className="st-nai" href={`/staff/consultations/${item.id}`}>
          <span className="st-nat">
            <span className="st-nat1">Consultation in progress</span>
            <span className="st-nas">
              {requestLine(item, names(item.jurisdictionId))}
            </span>
          </span>
          <span className="st-due">
            <b className="num">Now</b>
            <span>live</span>
          </span>
        </AppLink>
      </li>
    );
  }
  const urgent =
    item.respondBy !== null && Date.parse(item.respondBy) - now < URGENT_MS;
  return (
    <li>
      <div className="st-nai">
        <span className="st-nat">
          <span className="st-nat1">
            {item.path === "instant" ? "Talk Now request" : "Scheduled request"}
          </span>
          <span className="st-nas">
            {requestLine(item, names(item.jurisdictionId))}
          </span>
        </span>
        {item.respondBy === null ? (
          <span className="st-due">
            <span>No deadline recorded</span>
          </span>
        ) : (
          <span className="st-due">
            <b className="num">
              <LocalTime at={item.respondBy} style="time" />
            </b>
            <span className={urgent ? "st-urg" : undefined}>
              <Countdown
                until={item.respondBy}
                serverNow={now}
                fallback="Respond by this time"
                ended="Deadline passed"
              />
              {" left"}
            </span>
          </span>
        )}
      </div>
    </li>
  );
}

export function UpcomingItem({
  item,
  names,
}: {
  readonly item: ScheduleItem;
  readonly names: (id: string) => string | null;
}) {
  const jurisdiction = names(item.jurisdictionId);
  const line = [
    item.durationMinutes === null ? null : durationText(item.durationMinutes),
    item.path === "instant" ? "Talk Now" : "Scheduled",
    jurisdiction,
  ]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    <li>
      <AppLink className="st-upi" href={`/staff/consultations/${item.id}`}>
        <span className="st-upw num">
          {item.startsAt === null ? (
            <>
              <b>Now</b>
              <span>Talk Now</span>
            </>
          ) : (
            <>
              <b>
                <LocalTime at={item.startsAt} style="day" />
              </b>
              <span>
                <LocalTime at={item.startsAt} style="time" />
              </span>
            </>
          )}
        </span>
        <span className="st-nat">
          <span className="st-nat1">
            {`${modalityText(item.modality)} consultation`}
          </span>
          <span className="st-nas">{line}</span>
        </span>
        {item.state === "live" ? <Pill tone="success">Live</Pill> : null}
      </AppLink>
    </li>
  );
}

// The design's quiet Finance card, for a holder of the finance workspace:
// no figure, only the way to Finance.
export function FinanceCard() {
  return (
    <section className="w-card st-panel st-quiet s4" aria-labelledby="st-fq-h">
      <div className="st-ptop">
        <h2 className="st-h2" id="st-fq-h">
          Finance
        </h2>
      </div>
      <p className="st-qt">
        Payment figures are not shown on the dashboard. Payments, exceptions and
        reports are in Finance.
      </p>
      <AppLink className="st-link" href="/staff/finance">
        Open Finance
      </AppLink>
    </section>
  );
}
