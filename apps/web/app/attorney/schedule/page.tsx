// Attorney schedule (MVP-001 S4).
//
// Rendered on the server for every request and never indexed. The step-up
// gate comes first (MVP-001 S2); then the trusted session and the trusted
// attorney principal source decide access through the unchanged Security
// Shell, and the attorney's own schedule is read from the database: Talk
// Now as the server sees it, the calendar, the active availability rules and
// the time off not yet ended. Every instant comes from the database in UTC.
// The heartbeat only asks the server to observe this session; it never
// declares availability. Nothing of a client, a request or an Intake is
// shown.
//
// DEV-001 release 4 (pass 14b; HOSTED-UX-AUDIT A1, A2 and section 4.4, UX
// plan 3.1-3.7; the owner's UI/UX design, Attorney.dc.html Availability &
// pricing): the design's tool in place of the stacked forms and tables:
// - the section switch Hours · Response hours · Offerings & fees · Client
//   preview · Calendar, the attorney's one time zone and the header clock;
// - Hours: the month calendar (each day's open hours, bookings and held
//   requests, time off and extra hours, from the attorney's own calendar
//   read, at most 31 days a call), the selected date's editor beside it
//   (full width on a phone), the weekly hours (one row per weekday: a
//   switch, time chips and "+"), one list of specific dates and time off,
//   and Talk Now's settings card;
// - Response hours: the design's card with its "Not available yet" state and
//   the scheduling placeholder (owner decision A19: no value is chosen
//   here);
// - Client preview: the public profile's own booking panel and date picker
//   with the attorney's public offers and open times, as a client sees them
//   (inert), and the open times the public profile shows.
// The page reads only its own query values: the section, the selected date
// and the month shown, each checked strictly (anything else is the default).
// Every change posts an existing schedule action or a composed one made of
// the existing writes; the database decides each.

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  resolveOwnListings,
  type OwnListingsView,
} from "../../../src/application/attorney-listing.ts";
import {
  addDays,
  isoWeekdayOf,
  knownTimeZones,
  localToday,
  resolveAttorneySchedule,
  resolveScheduleCalendar,
  resolveSchedulingSettings,
  settingChoiceOf,
  type CalendarEntry,
  type InstantView,
  type RuleView,
  type SchedulingSettingsPage,
  type WeeklySpans,
} from "../../../src/application/attorney-schedule.ts";
import { isDate } from "../../../src/application/professional-records.ts";
import {
  zonedClockText,
  zonedDateOf,
  zonedWallOf,
} from "../../../src/application/zone-clock.ts";
import { DISCOVERY_SOURCES } from "../../../src/infrastructure/discovery/discovery-adapter.ts";
import { ATTORNEY_PROFESSIONAL_SOURCES } from "../../../src/infrastructure/professional/attorney-professional-adapter.ts";
import { ATTORNEY_SCHEDULE_SOURCES } from "../../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";
import {
  AttorneyGate,
  AttorneyWorkspace,
  AVAILABILITY_PAGES,
  NotAvailableYet,
  Pill,
} from "../../../src/presentation/attorney-workspace.tsx";
import {
  dayPlanOf,
  dayShortOf,
  dayTitleOf,
  isMonth,
  monthGridOf,
  monthOf,
  monthTitleOf,
  shiftMonth,
  spansText,
  totalMinutesOf,
  unionOf,
  type DayPlan,
} from "../../../src/presentation/availability-plan.ts";
import {
  Alert,
  AppLink,
  ButtonLink,
  Cluster,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import {
  panelLengthsOf,
  panelTypesOf,
} from "../../../src/presentation/booking-options.ts";
import { BookingPanel } from "../../../src/presentation/booking-panel.tsx";
import {
  clockLabelOf,
  minutesOf,
  rangeLabelOf,
  talkNowPausedText,
  WEEKDAY_LABELS,
} from "../../../src/presentation/schedule-labels.ts";
import { TalkNowDesktopAlerts } from "../../../src/presentation/talk-now-alerts.ts";
import { requireSteppedUp } from "../../account/gate.ts";
import {
  BookingSettingsForm,
  DateEditor,
  EndRuleForm,
  RemoveBlackoutForm,
  ResponseHoursForm,
  WeeklyHours,
  ZoneClock,
  PublishBar,
  ZonePicker,
  ZoneProvider,
  type WeeklyRow,
} from "./forms.tsx";
import { StrokeIcon } from "../../../src/presentation/stroke-icon.tsx";

export const metadata: Metadata = {
  title: "Availability & pricing",
  robots: { index: false, follow: false },
};

function GateFrame({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <AttorneyGate titleId="attorney-schedule-title" title={title}>
      {children}
    </AttorneyGate>
  );
}

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
const WEEKDAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// The page's own query values, each read strictly.
type Section = "hours" | "response" | "preview";

function sectionOf(value: unknown): Section {
  return value === "response" || value === "preview" ? value : "hours";
}

function oneValue(value: string | string[] | undefined): string | null {
  return typeof value === "string" ? value : null;
}

// How far ahead the month calendar goes (months after the current one).
const MONTHS_AHEAD = 12;

const SECTION_HREF: Readonly<Record<Section, string>> = Object.freeze({
  hours: "/attorney/schedule",
  response: "/attorney/schedule?section=response",
  preview: "/attorney/schedule?section=preview",
});

function dayHref(date: string): string {
  return `/attorney/schedule?month=${monthOf(date)}&date=${date}#date-editor`;
}

function monthHref(month: string): string {
  return `/attorney/schedule?month=${month}`;
}

// ---------------------------------------------------------------------------
// Talk Now (the sidebar's switch; this card holds its settings)
// ---------------------------------------------------------------------------

function TalkNowCard({
  instant,
  approved,
  zone,
}: {
  readonly instant: InstantView | null;
  readonly approved: boolean;
  readonly zone: string;
}) {
  // DEV-001 release 6 staging fixes (P4): why Talk Now is paused while on.
  const paused =
    instant !== null && instant.on
      ? talkNowPausedText(
          instant.state,
          instant.stateUntil,
          instant.nextProtectedStart,
          (at) => zonedClockText(at, zone),
        )
      : null;
  return (
    <section
      className="w-box w-card2 aw-talkcard"
      id="talk-now"
      aria-labelledby="talk-now-title"
    >
      <div className="w-ch">
        <h2 className="w-h2" id="talk-now-title">
          Talk Now
        </h2>
        <span className="grow"></span>
        {instant === null ? null : (
          <Pill tone={instant.on ? "success" : "neutral"}>
            {instant.on ? "On" : "Off"}
          </Pill>
        )}
      </div>
      <p className="sm aw-talk-now">
        {instant === null
          ? "Talk Now’s status couldn’t be read. Reload the page to try again."
          : instant.on && instant.expiresAt !== null
            ? // DEV-001 release 6 staging fixes (F9): no clock time. The lease's
              // expiry moves forward while a workspace is connected, so a time
              // drawn once went stale on a page left open.
              "On · stays on while a signed-in Rosuno workspace is connected."
            : "Off · turn it on with the Talk Now switch at the top of the sidebar."}
      </p>
      {paused === null ? null : (
        <p className="sm b" role="status">
          {paused}
        </p>
      )}
      {instant !== null && instant.otherSessionsOn > 0 ? (
        <p className="xs muted">
          {`Talk Now is also on in ${instant.otherSessionsOn === 1 ? "another signed-in session" : `${instant.otherSessionsOn} other signed-in sessions`}. Turning it off here turns it off there too.`}
        </p>
      ) : null}
      {instant !== null && !instant.configured && !instant.on ? (
        <NotAvailableYet reason="Rosuno hasn’t set up Talk Now yet, so it can’t be turned on." />
      ) : null}
      {!approved && instant !== null && !instant.on ? (
        <p className="xs muted">
          You can turn on Talk Now once your profile is approved.
        </p>
      ) : null}
      <p className="xs muted">
        Talk Now is one setting for your account: every signed-in session shows
        it, and turning it off in any of them turns it off everywhere. It stays
        on while a Rosuno workspace tab is open and connected, even in the
        background, and turns off shortly after Rosuno stops hearing from all of
        them. Signing out turns off what that session turned on.
      </p>
      <TalkNowDesktopAlerts />
    </section>
  );
}

// DEV-001 pass 11 (A-AVL-2): the open times the public profile shows, per
// jurisdiction where it is listed.
function ClientTimes({ listings }: { readonly listings: OwnListingsView }) {
  if (listings.status !== "ready") {
    return <Text tone="muted">This could not be checked right now.</Text>;
  }
  const listed = listings.listings.flatMap((listing) =>
    listing.profile !== null && listing.profile.status === "ready"
      ? [{ listing, windows: listing.profile.profile.windows }]
      : [],
  );
  if (listed.length === 0) {
    return (
      <Text tone="muted">
        Your public profile is not listed yet, so clients can&rsquo;t pick a
        time.
      </Text>
    );
  }
  return (
    <>
      {listed.map(({ listing, windows }) => (
        <div key={listing.jurisdictionId}>
          {listed.length > 1 ? (
            <p className="lbl aw-perf-ledger">{listing.jurisdiction}</p>
          ) : null}
          <div className="w-cvl">
            {windows.length === 0 ? (
              <div className="w-cvr none">
                <span className="sm b">No open times</span>
                {/* DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item
                    13): the booking horizon, configured per jurisdiction. */}
                <span className="sm">Within the booking period</span>
              </div>
            ) : (
              windows.map((window) => (
                <div className="w-cvr" key={window.startsAt}>
                  <span className="sm b">
                    <LocalTime at={window.startsAt} style="day-time" />
                  </span>
                  <span className="sm">
                    {"until "}
                    <LocalTime at={window.endsAt} style="time" />
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      ))}
    </>
  );
}

// The Client preview: the public profile's own booking panel (Schedule), as
// a client in the first listed jurisdiction sees it, inert.
function ClientChooser({ listings }: { readonly listings: OwnListingsView }) {
  const listed =
    listings.status === "ready"
      ? listings.listings.flatMap((listing) =>
          listing.profile !== null && listing.profile.status === "ready"
            ? [{ listing, view: listing.profile }]
            : [],
        )
      : [];
  const shown = listed[0];
  if (shown === undefined) {
    return (
      <div className="w-box w-card2">
        <p className="sm b">Clients can’t see your booking panel yet</p>
        <p className="xs muted">
          {listings.status === "ready"
            ? "Your public profile isn’t listed in any jurisdiction yet. Once it is, this shows exactly what clients can choose."
            : "This could not be checked right now."}
        </p>
      </div>
    );
  }
  const { listing, view } = shown;
  // DEV-001 pass 15c: the attorney's display name as recorded, never its
  // first word. DEV-001 release 6 (pass 17b): the public booking panel
  // itself (BookingPanel), inert, with the real open times clients see.
  const name = view.profile.displayName;
  const offers = view.offers;
  return (
    <div className="rz w-box aw-chooser">
      <aside
        className="pm2-r aw-chooser-panel"
        aria-label="Your booking panel, as clients see it"
      >
        <BookingPanel
          name={name}
          attorneyId={view.profile.attorneyId}
          jurisdictionId={listing.jurisdictionId}
          offers={offers}
          lengths={panelLengthsOf(view.options?.durations ?? null, offers)}
          types={panelTypesOf(view.options?.modalities ?? null, offers)}
          talkNow={false}
          schedule={view.nextStart !== null && offers.length > 0}
          nextOpening={view.nextStart}
          initial={{
            tab: "scheduled",
            length: null,
            type: null,
            date: null,
            slot: null,
          }}
          continuation={{ kind: "preview" }}
          syncAddress={false}
          footerNote={
            <p className="xs subtle rz-bp-preview">
              {`As clients in ${listing.jurisdiction} see it · preview only`}
            </p>
          }
        />
      </aside>
      {listed.length > 1 ? (
        <p className="xs subtle aw-chooser-more">
          {`Also listed in ${listed
            .slice(1)
            .map((entry) => entry.listing.jurisdiction)
            .join(", ")}.`}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Hours: the month calendar, weekly hours and the dates list
// ---------------------------------------------------------------------------

function cellClass(
  plan: DayPlan,
  month: string,
  today: string,
  selected: string,
): string {
  return [
    "w-amc aw-amc",
    monthOf(plan.date) === month ? null : "out",
    plan.date < today ? "past" : null,
    plan.date === today ? "today" : null,
    plan.allOff ? "off" : null,
    plan.date === selected ? "sel" : null,
  ]
    .filter((part) => part !== null)
    .join(" ");
}

// A commitment's chip and words in the day's "Clients can request" panel
// (DEV-001 release 6 staging fixes, P4: also a Talk Now Consultation).
const BUSY_CHIPS = Object.freeze({
  booking: "w-bz bk",
  hold: "w-bz hold",
  consultation: "w-bz live",
} as const);
const BUSY_WORDS = Object.freeze({
  booking: "Booked",
  hold: "Held request",
  consultation: "Talk Now consultation",
} as const);

function cellHours(plan: DayPlan): string {
  if (plan.allOff) {
    return "Time off";
  }
  return plan.open.length === 0 ? "Unavailable" : spansText(plan.open, true);
}

function cellLabel(plan: DayPlan): string {
  const parts = [
    dayTitleOf(plan.date),
    plan.allOff
      ? "time off"
      : plan.open.length === 0
        ? "unavailable"
        : spansText(plan.open),
  ];
  if (plan.busy.length > 0) {
    parts.push(`${plan.busy.length} booked or held`);
  }
  if (plan.extra.length > 0) {
    parts.push("extra hours");
  }
  if (plan.partOff) {
    parts.push("part time off");
  }
  return parts.join(", ");
}

function MonthCell({
  plan,
  month,
  today,
  selected,
}: {
  readonly plan: DayPlan;
  readonly month: string;
  readonly today: string;
  readonly selected: string;
}) {
  const content = (
    <>
      <span className="row between">
        <span className="w-amn num">{Number(plan.date.slice(8, 10))}</span>
        {plan.busy.length > 0 ? (
          <span className="w-amb" aria-hidden="true">
            {plan.busy.length}
          </span>
        ) : null}
      </span>
      <span className="w-amh2">{cellHours(plan)}</span>
      {plan.extra.length > 0 && !plan.allOff ? (
        <span className="w-amt date">Extra hours</span>
      ) : plan.partOff ? (
        <span className="w-amt off">Part off</span>
      ) : null}
    </>
  );
  const className = cellClass(plan, month, today, selected);
  return plan.date < today ? (
    <span className={className} aria-label={cellLabel(plan)}>
      {content}
    </span>
  ) : (
    <AppLink
      className={className}
      href={dayHref(plan.date)}
      aria-label={cellLabel(plan)}
      aria-current={plan.date === selected ? "date" : undefined}
    >
      {content}
    </AppLink>
  );
}

function Chevron({ back }: { readonly back: boolean }) {
  return (
    <StrokeIcon
      size={15}
      strokeWidth="2"
      shapes={[{ d: back ? "M15 6l-6 6 6 6" : "M9 6l6 6-6 6" }]}
    />
  );
}

function NavLink({
  href,
  label,
  back,
}: {
  readonly href: string | null;
  readonly label: string;
  readonly back: boolean;
}) {
  return href === null ? (
    <span className="xbtn" aria-disabled="true" aria-label={label}>
      <Chevron back={back} />
    </span>
  ) : (
    <AppLink className="xbtn" href={href} aria-label={label}>
      <Chevron back={back} />
    </AppLink>
  );
}

// The local date and minutes of an instant in the zone.
function localPoint(
  instant: string,
  zone: string,
): { readonly date: string; readonly minutes: number } | null {
  const at = Date.parse(instant);
  const date = zonedDateOf(at, zone);
  const wall = zonedWallOf(at, zone);
  if (date === null || wall === null) {
    return null;
  }
  return {
    date,
    minutes: Math.round((wall - Date.parse(`${date}T00:00:00Z`)) / 60000),
  };
}

type DateRow = {
  readonly key: string;
  readonly date: string;
  readonly kind: "extra" | "off";
  readonly text: string;
  readonly remove: ReactNode;
};

function timeOffText(startsAt: string, endsAt: string, zone: string): string {
  const start = localPoint(startsAt, zone);
  const end = localPoint(endsAt, zone);
  if (start === null || end === null) {
    return "";
  }
  if (start.minutes === 0 && end.minutes === 0) {
    const last = addDays(end.date, -1);
    return last <= start.date
      ? "All day"
      : `All day through ${dayShortOf(last)}`;
  }
  if (start.date === end.date) {
    return rangeLabelOf(start.minutes, end.minutes);
  }
  return `${clockLabelOf(start.minutes)} – ${dayShortOf(end.date)}, ${clockLabelOf(end.minutes)}`;
}

function DatesList({
  rows,
  today,
}: {
  readonly rows: readonly DateRow[];
  readonly today: string;
}) {
  if (rows.length === 0) {
    return (
      <p className="xs muted">
        No specific dates or time off ahead. Choose a date in the calendar to
        add some.
      </p>
    );
  }
  return (
    <div className="w-dl">
      {rows.map((row) => (
        <div className="w-dlr aw-dlr" key={row.key}>
          {row.date >= today ? (
            <AppLink className="sm b w-dld" href={dayHref(row.date)}>
              {dayShortOf(row.date)}
            </AppLink>
          ) : (
            <span className="sm b w-dld">{dayShortOf(row.date)}</span>
          )}
          <span className={row.kind === "off" ? "w-dlk off" : "w-dlk open"}>
            {row.kind === "off" ? "Time off" : "Extra hours"}
          </span>
          <span className="xs muted grow ell">{row.text}</span>
          {row.remove}
        </div>
      ))}
    </div>
  );
}

function weeklyRowsOf(
  rules: readonly RuleView[],
  today: string,
): readonly WeeklyRow[] {
  const note = (rule: RuleView): string | null =>
    rule.effectiveFrom !== null && rule.effectiveFrom > today
      ? `from ${dayShortOf(rule.effectiveFrom)}`
      : rule.effectiveUntil !== null
        ? `until ${dayShortOf(rule.effectiveUntil)}`
        : null;
  return WEEKDAYS.map((weekday) => ({
    weekday,
    chips: rules
      .filter((rule) => rule.kind === "recurring" && rule.weekday === weekday)
      .map((rule) => ({
        id: rule.id,
        from: minutesOf(rule.startTime) ?? 0,
        until: minutesOf(rule.endTime) ?? 0,
        zone: rule.timezone,
        note: note(rule),
      }))
      .sort((a, b) => a.from - b.from),
  }));
}

function weeklyHoursOf(rows: readonly WeeklyRow[]): string {
  const minutes = rows.reduce(
    (sum, row) =>
      sum +
      totalMinutesOf(
        unionOf(row.chips.map((chip) => [chip.from, chip.until] as const)),
      ),
    0,
  );
  const hours = Math.round((minutes / 60) * 2) / 2;
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
}

function WhyRows({
  plan,
  weekday,
}: {
  readonly plan: DayPlan;
  readonly weekday: number;
}) {
  const rows: readonly (readonly [string, string, boolean])[] = [
    [
      `Every ${WEEKDAY_LABELS[weekday]}`,
      plan.weekly.length === 0 ? "Unavailable" : spansText(plan.weekly),
      plan.weekly.length > 0,
    ],
    [
      "Extra hours on this date",
      plan.extra.length === 0 ? "None" : spansText(plan.extra),
      plan.extra.length > 0,
    ],
    [
      "Time off",
      plan.off.length === 0
        ? "None"
        : plan.allOff
          ? "All day"
          : spansText(plan.off),
      plan.off.length > 0,
    ],
  ];
  return (
    <details className="aw-why">
      <summary className="w-disc xs">
        <StrokeIcon
          className="w-chev"
          size={13}
          strokeWidth="2"
          shapes={[{ d: "M6 9l6 6 6-6" }]}
        />
        Why these hours?
      </summary>
      <div className="w-why">
        {rows.map(([label, value, counts]) => (
          <div className={counts ? "w-whyr win" : "w-whyr"} key={label}>
            <span className="xs b">{label}</span>
            <span className="xs muted">{value}</span>
          </div>
        ))}
        <p className="xs subtle aw-why-note">
          A date&rsquo;s extra hours are added to your weekly hours, and time
          off is taken away from both.
        </p>
      </div>
    </details>
  );
}

// DEV-001 release 6 staging fixes (P4; Attorney.dc.html Response hours): the
// attorney's own response hours (with their confirmed state) and booking
// settings, each a choice among the options Rosuno's scheduling policy offers
// in every place the attorney is licensed; without options, Rosuno's value is
// shown as it applies.
function hoursSummary(spans: WeeklySpans): string {
  const days = [
    ["mon", "Mon"],
    ["tue", "Tue"],
    ["wed", "Wed"],
    ["thu", "Thu"],
    ["fri", "Fri"],
    ["sat", "Sat"],
    ["sun", "Sun"],
  ] as const;
  const listed = days.filter(([key]) => (spans[key] ?? []).length > 0);
  if (listed.length === 0) {
    return "no response hours";
  }
  return listed
    .map(
      ([key, label]) =>
        `${label} ${(spans[key] ?? [])
          .map(([from, until]) =>
            rangeLabelOf(minutesOf(from) ?? 0, minutesOf(until) ?? 1440),
          )
          .join(", ")}`,
    )
    .join("; ");
}

function ResponseSection({
  page,
}: {
  readonly page: SchedulingSettingsPage | null;
}) {
  if (page === null || page.status !== "ready") {
    return (
      <div className="w-wrap-s aw-rsp">
        <section className="w-box w-card2" aria-labelledby="h-rsp">
          <div className="w-ch">
            <h2 className="w-h2" id="h-rsp">
              Response hours
            </h2>
          </div>
          <Alert tone="error" title="Couldn’t be read" role="alert">
            Your response hours and booking settings couldn&rsquo;t be read
            right now. Please try again later.
          </Alert>
        </section>
      </div>
    );
  }
  const applying = page.jurisdictions.filter((j) => j.selected && j.hoursApply);
  const suggestion =
    applying.find((j) => j.suggestedHours !== null)?.suggestedHours ?? null;
  const confirmed = page.settings.confirmedAt !== null;
  const receiving = applying.some((j) => j.receiving === true);
  const horizons = [
    ...new Set(
      page.jurisdictions
        .filter((j) => j.selected)
        .map((j) => j.horizonDays ?? 14),
    ),
  ];
  return (
    <div className="w-wrap-s aw-rsp">
      <section className="w-box w-card2" aria-labelledby="h-rsp">
        <div className="w-ch">
          <h2 className="w-h2" id="h-rsp">
            Response hours
          </h2>
        </div>
        <p className="xs muted">
          When you&rsquo;ll answer scheduled requests. Clients can only request
          times you can answer in time.
        </p>
        {applying.length === 0 ? (
          <p className="xs muted" role="status">
            Rosuno gives you a fixed time to answer each scheduled request where
            you&rsquo;re licensed, so your response hours don&rsquo;t limit
            which times clients can request yet.
          </p>
        ) : confirmed && receiving ? (
          <p className="sm b aw-rsp-state" role="status">
            Confirmed · you&rsquo;re receiving scheduled requests
          </p>
        ) : (
          <Alert tone="warning" title="Review and confirm" role="status">
            {confirmed
              ? "With no response hours, you won’t receive scheduled requests. Talk Now isn’t affected."
              : "Confirm your response hours to start receiving scheduled requests."}
          </Alert>
        )}
        {!confirmed && suggestion !== null ? (
          <p className="xs muted">
            {`We’ve suggested ${hoursSummary(suggestion)}. Change them to fit your week.`}
          </p>
        ) : null}
        <ResponseHoursForm
          initial={confirmed ? page.settings.responseHours : suggestion}
          confirmed={confirmed}
        />
        {page.settings.zone === null ? null : (
          <p className="xs subtle">
            {`In your time zone (${page.settings.zone.replaceAll("_", " ")}).`}
          </p>
        )}
      </section>
      <section
        className="w-box w-card2 aw-rsp-set"
        aria-label="Booking settings"
      >
        <BookingSettingsForm
          choices={{
            preparation: settingChoiceOf(page, "preparation"),
            recovery: settingChoiceOf(page, "recovery"),
            notice: settingChoiceOf(page, "notice"),
          }}
          horizon={horizons
            .map((days) => `${days} ${days === 1 ? "day" : "days"}`)
            .join(" or ")}
        />
      </section>
    </div>
  );
}

export default async function AttorneySchedulePage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly section?: string | string[];
    readonly date?: string | string[];
    readonly month?: string | string[];
  }>;
}) {
  // The schedule belongs to each request on the server; never prerender it.
  await connection();
  await requireSteppedUp("attorney", "/attorney/schedule", null, searchParams);
  const asked = await searchParams;
  const view = await resolveAttorneySchedule(ATTORNEY_SCHEDULE_SOURCES);
  if (view.status === "sign-in-required") {
    return (
      <GateFrame title="Sign in to continue">
        <Text tone="muted">
          The schedule is available only to a signed-in account with attorney
          access.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href="/sign-in?continuation=%2Fattorney%2Fschedule"
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <GateFrame title="Schedule not available">
        <Alert tone="warning" title="No schedule access" role="status">
          This account does not have access to an attorney schedule.
        </Alert>
        <Cluster>
          <ButtonLink variant="tertiary" href="/">
            Return to the home page
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status !== "ready") {
    return (
      <GateFrame title="Schedule unavailable">
        <Alert
          tone="error"
          title="The schedule could not be opened"
          role="alert"
        >
          Your schedule could not be read right now. Please try again later.
        </Alert>
        <Cluster>
          <ButtonLink variant="tertiary" href="/attorney/dashboard">
            Attorney workspace
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  const section = sectionOf(oneValue(asked.section));
  // DEV-001 release 6 staging fixes (F6): the page edits hours in the zone
  // they are kept in (the latest rule's own zone); without hours, in the
  // attorney's preferred time zone (else the browser's, chosen in the page).
  const kept = view.ruleZone;
  const zone = kept ?? view.displayZone;
  const zones = knownTimeZones();
  // Today in the page's time zone (the server's own clock reading).
  const today = localToday(view.now, zone);
  const thisMonth = monthOf(today);
  const lastMonth = shiftMonth(thisMonth, MONTHS_AHEAD);
  const askedDate = oneValue(asked.date);
  const askedMonth = oneValue(asked.month);
  const month =
    isMonth(askedMonth) && askedMonth >= thisMonth && askedMonth <= lastMonth
      ? askedMonth
      : isDate(askedDate) && askedDate >= today
        ? monthOf(askedDate)
        : thisMonth;
  const selected =
    isDate(askedDate) && askedDate >= today && monthOf(askedDate) === month
      ? askedDate
      : month === thisMonth
        ? today
        : `${month}-01`;
  // DEV-001 pass 11 (A-AVL-2): what the public profile offers clients, read
  // after the schedule (each deciding access again); the Client preview only.
  // DEV-001 release 6 staging fixes (P4): the attorney's own response hours
  // and booking settings, read for their section only.
  const settingsPage =
    section === "response"
      ? await resolveSchedulingSettings(ATTORNEY_SCHEDULE_SOURCES)
      : null;
  const listings =
    section === "preview"
      ? await resolveOwnListings(
          ATTORNEY_PROFESSIONAL_SOURCES,
          DISCOVERY_SOURCES,
        )
      : null;
  // The month shown, from the attorney's own calendar read (never further
  // back than the database answers).
  const grid = monthGridOf(month);
  const readFrom =
    grid[0] < addDays(view.today, -30) ? addDays(view.today, -30) : grid[0];
  const readDays =
    Math.round(
      (Date.parse(`${grid[grid.length - 1]}T00:00:00Z`) -
        Date.parse(`${readFrom}T00:00:00Z`)) /
        86400000,
    ) + 1;
  const monthEntries: readonly CalendarEntry[] | null =
    section === "hours"
      ? await resolveScheduleCalendar(
          ATTORNEY_SCHEDULE_SOURCES,
          readFrom,
          readDays,
        )
      : null;
  const oneTime = new Set(
    view.rules
      .filter((rule) => rule.kind === "one_time")
      .map((rule) => rule.id),
  );
  const plans = grid.map((date) =>
    dayPlanOf(date, zone, monthEntries ?? [], oneTime),
  );
  const plan =
    plans.find((entry) => entry.date === selected) ??
    dayPlanOf(selected, zone, monthEntries ?? [], oneTime);
  const weekday = isoWeekdayOf(selected);
  const weeklyRows = weeklyRowsOf(view.rules, today);
  const extras = view.rules
    .filter((rule) => rule.kind === "one_time" && rule.date === selected)
    .map((rule) => ({
      id: rule.id,
      from: minutesOf(rule.startTime) ?? 0,
      until: minutesOf(rule.endTime) ?? 0,
    }));
  const dateRows: DateRow[] = [
    ...view.rules
      .filter((rule) => rule.kind === "one_time" && (rule.date ?? "") >= today)
      .map((rule) => ({
        key: `rule-${rule.id}`,
        date: rule.date as string,
        kind: "extra" as const,
        text: rangeLabelOf(
          minutesOf(rule.startTime) ?? 0,
          minutesOf(rule.endTime) ?? 0,
        ),
        remove: <EndRuleForm ruleId={rule.id} />,
      })),
    ...view.blackouts.map((blackout) => ({
      key: `off-${blackout.id}`,
      date: localPoint(blackout.startsAt, zone)?.date ?? today,
      kind: "off" as const,
      text: timeOffText(blackout.startsAt, blackout.endsAt, zone),
      remove: blackout.removable ? (
        <RemoveBlackoutForm blackoutId={blackout.id} />
      ) : (
        <span className="xs subtle">Started</span>
      ),
    })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const previousDate = selected > today ? addDays(selected, -1) : null;
  const nextDate = addDays(selected, 1);
  return (
    <ZoneProvider kept={kept} preferred={view.preferredZone} zones={zones}>
      <AttorneyWorkspace
        section="availability"
        titleId="attorney-schedule-title"
        title="Availability & pricing"
        description="When clients can request you, and what you charge"
        width="wide"
        talk={view.instant === null ? null : view.instant.on}
        aside={<ZoneClock />}
        pages={{
          label: "Availability sections",
          links: AVAILABILITY_PAGES,
          current: SECTION_HREF[section],
          aside: section === "hours" ? <ZonePicker /> : undefined,
        }}
        // DEV-001 pass 16b: before approval, the applicant's own navigation
        // (hours are prepared from the applicant workspace's Overview).
        applicant={view.stage === "approved" ? null : "/attorney/application"}
      >
        {section === "response" ? (
          <ResponseSection page={settingsPage} />
        ) : section === "preview" ? (
          <div className="w-pvw aw-pvw">
            <ClientChooser listings={listings as OwnListingsView} />
            <section
              className="w-box w-card2"
              aria-labelledby="client-times-title"
            >
              <div className="w-ch">
                <h2 className="w-h2" id="client-times-title">
                  Times a client can pick
                </h2>
              </div>
              <p className="xs muted">
                Open hours minus time off, consultations and held requests: the
                first open times your public profile shows within the booking
                period (how far ahead clients can book), in your browser&rsquo;s
                time zone.
              </p>
              <ClientTimes listings={listings as OwnListingsView} />
            </section>
          </div>
        ) : (
          <div className="aw-avgrid2">
            <section
              className="w-box w-card2 aw-month"
              aria-labelledby="month-title"
            >
              <div className="w-ch">
                <h2 className="w-h2" id="month-title">
                  {monthTitleOf(month)}
                </h2>
                <div className="row aw-mnav">
                  <NavLink
                    href={
                      month > thisMonth
                        ? monthHref(shiftMonth(month, -1))
                        : null
                    }
                    label="Previous month"
                    back
                  />
                  <NavLink
                    href={
                      month < lastMonth ? monthHref(shiftMonth(month, 1)) : null
                    }
                    label="Next month"
                    back={false}
                  />
                </div>
                <span className="grow"></span>
                <span className="xs muted">Select a date to change it</span>
              </div>
              {monthEntries === null ? (
                <p className="xs muted" role="status">
                  This month&rsquo;s calendar couldn&rsquo;t be read right now.
                  Your weekly hours and dates below are up to date.
                </p>
              ) : null}
              <div className="w-amh" aria-hidden="true">
                {WEEKDAY_SHORT.map((day) => (
                  <span key={day}>{day}</span>
                ))}
              </div>
              <div
                className="w-amg"
                role="group"
                aria-label={monthTitleOf(month)}
              >
                {plans.map((entry) => (
                  <MonthCell
                    key={entry.date}
                    plan={entry}
                    month={month}
                    today={today}
                    selected={selected}
                  />
                ))}
              </div>
              <div className="w-legend w-legend-in" aria-label="Legend">
                <span>
                  <b className="w-amb">1</b>Booked or held
                </span>
                <span>
                  <i className="lg aw-lgextra" aria-hidden="true"></i>Extra
                  hours
                </span>
                <span>
                  <i className="lg sem-off" aria-hidden="true"></i>Time off
                </span>
              </div>
            </section>
            <aside
              className="w-box w-aved aw-dated"
              id="date-editor"
              aria-labelledby="date-editor-title"
            >
              <div className="w-aveh">
                <NavLink
                  href={previousDate === null ? null : dayHref(previousDate)}
                  label="Previous day"
                  back
                />
                <h2 className="w-h3 grow" id="date-editor-title">
                  {dayTitleOf(selected)}
                </h2>
                <NavLink
                  href={dayHref(nextDate)}
                  label="Next day"
                  back={false}
                />
              </div>
              <div className="w-now2">
                <span className="xs muted">Clients can request</span>
                <p className="w-big">
                  {plan.open.length === 0 ? "No hours" : spansText(plan.open)}
                </p>
                {plan.busy.length === 0 ? null : (
                  <div className="w-busy">
                    {plan.busy.map((item) => (
                      <span className={BUSY_CHIPS[item.kind]} key={item.key}>
                        {`${BUSY_WORDS[item.kind]} · ${rangeLabelOf(item.from, item.until)}`}
                      </span>
                    ))}
                  </div>
                )}
                <WhyRows plan={plan} weekday={weekday} />
              </div>
              <DateEditor
                key={selected}
                date={selected}
                weekday={weekday}
                plan={plan}
                extras={extras}
              />
            </aside>
            <PublishBar />
            <section
              className="w-box w-card2 aw-weekly"
              aria-labelledby="weekly-title"
              id="weekly-hours"
            >
              <div className="w-ch">
                <h2 className="w-h2" id="weekly-title">
                  Weekly hours
                </h2>
                <span className="xs muted">
                  {"Repeats every week · "}
                  <span className="num">{weeklyHoursOf(weeklyRows)}</span>
                  {" h"}
                </span>
              </div>
              <WeeklyHours rows={weeklyRows} />
            </section>
            <section
              className="w-box w-card2 aw-dates"
              aria-labelledby="dates-title"
            >
              <div className="w-ch">
                <h2 className="w-h2" id="dates-title">
                  Specific dates &amp; time off
                </h2>
              </div>
              <DatesList rows={dateRows} today={today} />
            </section>
            <TalkNowCard
              instant={view.instant}
              approved={view.stage === "approved"}
              zone={view.displayZone}
            />
          </div>
        )}
      </AttorneyWorkspace>
    </ZoneProvider>
  );
}
