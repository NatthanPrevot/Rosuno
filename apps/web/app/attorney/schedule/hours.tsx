"use client";

// The attorney's Hours section (DEV-001 release 4, pass 14b; Attorney.dc.html
// Availability & pricing: the month calendar, the selected date's editor,
// the weekly hours and the list of specific dates and time off).
//
// DEV-001 release 6 staging fixes (P4, F12): drawn in the browser so that the
// unpublished draft shows in place. Every change in the editor is a draft
// change; the month calendar, "Clients can request", the weekly hours and
// the dates list show the schedule as the draft would leave it (the
// database's own calendar read with the draft's operations laid over it, in
// the publish set's order) until "Publish changes" sends the set once or
// "Discard" drops it. A draft rule or time off has no removal of its own (it
// is marked "Unpublished"; discarding the draft removes it). Display only:
// the database decides every operation when the set is published.

import { useMemo, type ReactNode } from "react";

import type {
  BlackoutView,
  CalendarEntry,
  RuleView,
} from "../../../src/application/attorney-schedule.ts";
import {
  zonedDateOf,
  zonedWallOf,
} from "../../../src/application/zone-clock.ts";
import {
  draftedScheduleOf,
  isDraftId,
  nextDate,
  weekdayOf,
} from "../../../src/presentation/availability-draft.ts";
import {
  dayPlanOf,
  dayShortOf,
  dayTitleOf,
  monthOf,
  monthTitleOf,
  shiftMonth,
  spansText,
  totalMinutesOf,
  unionOf,
  type DayPlan,
} from "../../../src/presentation/availability-plan.ts";
import { AppLink } from "../../../src/presentation/design-system.tsx";
import {
  clockLabelOf,
  minutesOf,
  rangeLabelOf,
  WEEKDAY_LABELS,
} from "../../../src/presentation/schedule-labels.ts";
import { StrokeIcon } from "../../../src/presentation/stroke-icon.tsx";
import {
  DateEditor,
  EndRuleForm,
  PublishBar,
  RemoveBlackoutForm,
  useDraftOperations,
  WeeklyHours,
  type WeeklyRow,
} from "./forms.tsx";

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
const WEEKDAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// The words a draft item carries in place of its removal.
export const UNPUBLISHED_MARK = "Unpublished";

function dayHref(date: string): string {
  return `/attorney/schedule?month=${monthOf(date)}&date=${date}#date-editor`;
}

function monthHref(month: string): string {
  return `/attorney/schedule?month=${month}`;
}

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
  // DEV-001 release 6 staging fixes (P3): a time change's held new time.
  time_change: "w-bz hold",
} as const);
const BUSY_WORDS = Object.freeze({
  booking: "Booked",
  hold: "Held request",
  consultation: "Talk Now consultation",
  time_change: "Time change requested",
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
    <span className="xbtn" role="img" aria-disabled="true" aria-label={label}>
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
    const last = nextDate(end.date, -1);
    return last <= start.date
      ? "All day"
      : `All day through ${dayShortOf(last)}`;
  }
  if (start.date === end.date) {
    return rangeLabelOf(start.minutes, end.minutes);
  }
  return `${clockLabelOf(start.minutes)} – ${dayShortOf(end.date)}, ${clockLabelOf(end.minutes)}`;
}

function Unpublished() {
  return <span className="xs subtle">{UNPUBLISHED_MARK}</span>;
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
    isDraftId(rule.id)
      ? UNPUBLISHED_MARK.toLowerCase()
      : rule.effectiveFrom !== null && rule.effectiveFrom > today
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

export function HoursSection({
  rules,
  blackouts,
  entries,
  grid,
  zone,
  month,
  thisMonth,
  lastMonth,
  today,
  selected,
  children,
}: {
  readonly rules: readonly RuleView[];
  readonly blackouts: readonly BlackoutView[];
  // The attorney's own calendar read for the month shown, or null when it
  // could not be read.
  readonly entries: readonly CalendarEntry[] | null;
  readonly grid: readonly string[];
  readonly zone: string;
  readonly month: string;
  readonly thisMonth: string;
  readonly lastMonth: string;
  readonly today: string;
  readonly selected: string;
  // Talk Now's settings card (drawn by the page).
  readonly children?: ReactNode;
}) {
  const operations = useDraftOperations();
  const drafted = useMemo(
    () => draftedScheduleOf({ rules, blackouts, entries }, operations, grid),
    [rules, blackouts, entries, operations, grid],
  );
  const plans = grid.map((date) =>
    dayPlanOf(date, zone, drafted.entries ?? [], drafted.oneTime),
  );
  const plan =
    plans.find((entry) => entry.date === selected) ??
    dayPlanOf(selected, zone, drafted.entries ?? [], drafted.oneTime);
  const weekday = weekdayOf(selected);
  const weeklyRows = weeklyRowsOf(drafted.rules, today);
  const extras = drafted.rules
    .filter(
      (rule) =>
        rule.kind === "one_time" &&
        rule.date === selected &&
        !isDraftId(rule.id),
    )
    .map((rule) => ({
      id: rule.id,
      from: minutesOf(rule.startTime) ?? 0,
      until: minutesOf(rule.endTime) ?? 0,
    }));
  const dateRows: DateRow[] = [
    ...drafted.rules
      .filter((rule) => rule.kind === "one_time" && (rule.date ?? "") >= today)
      .map((rule) => ({
        key: `rule-${rule.id}`,
        date: rule.date as string,
        kind: "extra" as const,
        text: rangeLabelOf(
          minutesOf(rule.startTime) ?? 0,
          minutesOf(rule.endTime) ?? 0,
        ),
        remove: isDraftId(rule.id) ? (
          <Unpublished />
        ) : (
          <EndRuleForm ruleId={rule.id} />
        ),
      })),
    ...drafted.blackouts.map((blackout) => ({
      key: `off-${blackout.id}`,
      date: localPoint(blackout.startsAt, zone)?.date ?? today,
      kind: "off" as const,
      text: timeOffText(blackout.startsAt, blackout.endsAt, zone),
      remove: isDraftId(blackout.id) ? (
        <Unpublished />
      ) : blackout.removable ? (
        <RemoveBlackoutForm blackoutId={blackout.id} />
      ) : (
        <span className="xs subtle">Started</span>
      ),
    })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const previousDate = selected > today ? nextDate(selected, -1) : null;
  const followingDate = nextDate(selected, 1);
  return (
    <div className="aw-avgrid2">
      <section className="w-box w-card2 aw-month" aria-labelledby="month-title">
        <div className="w-ch">
          <h2 className="w-h2" id="month-title">
            {monthTitleOf(month)}
          </h2>
          <div className="row aw-mnav">
            <NavLink
              href={month > thisMonth ? monthHref(shiftMonth(month, -1)) : null}
              label="Previous month"
              back
            />
            <NavLink
              href={month < lastMonth ? monthHref(shiftMonth(month, 1)) : null}
              label="Next month"
              back={false}
            />
          </div>
          <span className="grow"></span>
          <span className="xs muted">
            {drafted.drafted
              ? "Showing your unpublished changes"
              : "Select a date to change it"}
          </span>
        </div>
        {entries === null ? (
          <p className="xs muted" role="status">
            This month&rsquo;s calendar couldn&rsquo;t be read right now. Your
            weekly hours and dates below are up to date.
          </p>
        ) : null}
        <div className="w-amh" aria-hidden="true">
          {WEEKDAY_SHORT.map((day) => (
            <span key={day}>{day}</span>
          ))}
        </div>
        <div className="w-amg" role="group" aria-label={monthTitleOf(month)}>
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
            <i className="lg aw-lgextra" aria-hidden="true"></i>Extra hours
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
            href={dayHref(followingDate)}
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
      <section className="w-box w-card2 aw-dates" aria-labelledby="dates-title">
        <div className="w-ch">
          <h2 className="w-h2" id="dates-title">
            Specific dates &amp; time off
          </h2>
        </div>
        <DatesList rows={dateRows} today={today} />
      </section>
      {children}
    </div>
  );
}
