"use client";

// Attorney schedule forms (MVP-001 S4).
//
// Each form posts to its server action and shows only the fixed message for
// the state that action returns. The server decides afresh on every
// submission. Hidden fields only name which of the attorney's own rules or
// Blackouts a form concerns; the server checks that ownership itself. Plain
// entries are kept when React resets a form after a refused submission
// (MVP-001 D-2).
//
// DEV-001 release 4 (pass 14b; HOSTED-UX-AUDIT A1 and section 4.4, UX plan
// 3.1-3.5; Attorney.dc.html Availability & pricing): the design's tool in
// place of the raw forms:
// - one "Your time zone" for the whole page (searchable, friendly names, the
//   browser's zone until the attorney has hours, which keep their own zone),
//   which every form below sends; choosing another zone once hours exist
//   moves them there (the same local times), after a confirmation;
// - weekly hours: one row per weekday with a switch, time chips and "+";
//   a chip opens the inline editor (15-minute time choices, "Copy to
//   Mon–Fri", "Remove"); the switch turned off ends that weekday's hours
//   after a confirmation;
// - the date editor of the selected date: "Clients can request", the
//   bookings and held requests that day, "Why these hours?", the three tasks
//   (Set hours, Add extra hours, Add time off with All day and "through"),
//   "After this change", and the date's own removals;
// - Talk Now's on/off button in plain words.
// Every time choice is a 15-minute step; every value is checked again by the
// server, and the database decides every change.

import {
  createContext,
  useActionState,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import {
  INITIAL_SCHEDULE_STATE,
  type ImpactsState,
  type PublishOperation,
  type ScheduleActionState,
  type ScheduleOutcome,
  type SettingChoice,
  type WeeklySpans,
} from "../../../src/application/attorney-schedule.ts";
import { zoneShortName } from "../../../src/application/zone-clock.ts";
import {
  afterTaskOf,
  spansText,
  zoneLabelOf,
  type DayPlan,
  type DayTask,
  type Span,
} from "../../../src/presentation/availability-plan.ts";
import { Alert, FormSubmit } from "../../../src/presentation/design-system.tsx";
import { keepEntries } from "../../../src/presentation/form-entries.ts";
import {
  clockLabelOf,
  DRAFT_CHANGE_LABELS,
  impactLineText,
  minutesOf,
  OUTCOME_MESSAGES,
  PUBLISH_DIALOG_TITLE,
  PUBLISH_NEVER_MOVED,
  unpublishedBadgeText,
  rangeLabelOf,
  TIME_STEPS,
  timeValueOf,
  WEEKDAY_LABELS,
} from "../../../src/presentation/schedule-labels.ts";
import {
  addAvailabilityRule,
  addTimeOff,
  confirmOwnResponseHours,
  copyToWeekdays,
  deleteBlackout,
  endAvailabilityRule,
  moveToZone,
  previewChanges,
  publishChanges,
  replaceWeeklyRule,
  saveBookingSettings,
  setHoursOnDate,
  setInstantMode,
  setPreferredZone,
  turnOffWeekday,
} from "./actions.ts";

type Action = (
  previous: ScheduleActionState,
  formData: FormData,
) => Promise<ScheduleActionState>;

function useForm(action: Action) {
  return useActionState(action, INITIAL_SCHEDULE_STATE);
}

// ---------------------------------------------------------------------------
// DEV-001 release 6 staging fixes (P4, F12): the draft. Every change in the
// editor (weekly hours, hours added to a weekday, a weekday turned off,
// "Copy to Mon–Fri", a date's hours, extra hours on a date, time off, a
// single removal, moving the hours to a time zone) is computed by the server
// and kept here, unsent, until "Publish changes" sends them as one set.
// ---------------------------------------------------------------------------

type DraftEntry = {
  readonly label: string;
  readonly operations: readonly PublishOperation[];
};

type DraftContextValue = {
  readonly entries: readonly DraftEntry[];
  readonly add: (state: ScheduleActionState) => void;
  readonly clear: () => void;
};

const DraftContext = createContext<DraftContextValue>({
  entries: [],
  add: () => undefined,
  clear: () => undefined,
});

export function DraftProvider({ children }: { readonly children: ReactNode }) {
  const [entries, setEntries] = useState<readonly DraftEntry[]>([]);
  const value = useMemo(
    () => ({
      entries,
      add: (state: ScheduleActionState) => {
        if (state.status !== "draft" || state.operations.length === 0) {
          return;
        }
        setEntries((current) => [
          ...current,
          {
            label: DRAFT_CHANGE_LABELS[state.outcome] ?? "Change availability",
            operations: state.operations,
          },
        ]);
      },
      clear: () => setEntries([]),
    }),
    [entries],
  );
  return (
    <DraftContext.Provider value={value}>{children}</DraftContext.Provider>
  );
}

// A composed change's form: its draft is added once to the page's draft.
function useDraftForm(action: Action) {
  const form = useForm(action);
  const { add } = useContext(DraftContext);
  const added = useRef<ScheduleActionState>(form[0]);
  useEffect(() => {
    if (form[0] !== added.current && form[0].status === "draft") {
      added.current = form[0];
      add(form[0]);
    }
  }, [form, add]);
  return form;
}

// The draft's operations in order (the calendar shows them laid over the
// schedule).
export function useDraftOperations(): readonly PublishOperation[] {
  const { entries } = useContext(DraftContext);
  return useMemo(() => entries.flatMap((entry) => entry.operations), [entries]);
}

function DraftField() {
  return <input type="hidden" name="draft" value="on" />;
}

// The outcomes that mean the change the form asked for is now true.
const DONE: ReadonlySet<ScheduleOutcome> = new Set([
  "rule_created",
  "rule_deactivated",
  "rule_already_inactive",
  "blackout_created",
  "blackout_removed",
  "hours_saved",
  "hours_copied",
  "day_closed",
  "date_hours_set",
  "time_off_added",
  "zone_changed",
  // DEV-001 release 6 staging fixes (F6): "Recorded".
  "zone_preference_saved",
  "zone_preference_unchanged",
]);

function isDone(state: ScheduleActionState): boolean {
  return (
    (state.status === "outcome" && DONE.has(state.outcome)) ||
    state.status === "draft"
  );
}

function Outcome({ state }: { readonly state: ScheduleActionState }) {
  switch (state.status) {
    case "outcome": {
      const message = OUTCOME_MESSAGES[state.outcome];
      return (
        <Alert tone={message.tone} title={message.title} role="status">
          {message.body}
        </Alert>
      );
    }
    case "invalid":
      return (
        <Alert tone="error" title="Check the times" role="alert">
          {Object.values(state.fieldErrors)[0]?.[0] ??
            "Some details need attention before this can be saved."}
        </Alert>
      );
    case "unconfirmed":
      return (
        <Alert
          tone="error"
          title="The change could not be confirmed"
          role="alert"
        >
          Your change may or may not have been saved. Refresh the page to see
          your current schedule before trying again.
        </Alert>
      );
    case "sign-in-required":
      return (
        <Alert tone="warning" title="Sign in again" role="alert">
          Your session has ended. Sign in again to continue.
        </Alert>
      );
    case "denied":
      return (
        <Alert tone="warning" title="Not available" role="alert">
          This change is not available for this account.
        </Alert>
      );
    case "unavailable":
      return (
        <Alert tone="error" title="Unavailable" role="alert">
          This could not be completed right now. Please try again later.
        </Alert>
      );
    case "draft":
      return (
        <Alert
          tone="information"
          title="Added to your unpublished changes"
          role="status"
        >
          Publish your changes when you’re ready. Nothing changes for clients
          until then.
        </Alert>
      );
    case "step-up-required":
      return (
        <Alert tone="warning" title="Confirm your sign-in" role="alert">
          Nothing was sent. This change needs a sign-in confirmed with a code
          from your authenticator app. Reload this page to confirm it, then try
          again.
        </Alert>
      );
    default:
      return null;
  }
}

// A refusal in full; a change that went through as one quiet word (the page
// itself shows the change).
function Notice({ state }: { readonly state: ScheduleActionState }) {
  if (state.status === "idle") {
    return null;
  }
  if (state.status === "draft") {
    return (
      <span className="xs aw-saved" role="status">
        Added to your unpublished changes
      </span>
    );
  }
  if (isDone(state) && state.status === "outcome") {
    return (
      <span className="xs aw-saved" role="status">
        {OUTCOME_MESSAGES[state.outcome].title}
      </span>
    );
  }
  return <Outcome state={state} />;
}

export const DST_NOTE =
  "Hours that cross a daylight-saving change aren’t offered on that date.";

// ---------------------------------------------------------------------------
// The attorney's time zone
// ---------------------------------------------------------------------------

type ZoneContextValue = {
  // The zone every form on the page sends.
  readonly zone: string;
  // The zone the attorney's hours are kept in, or null without hours.
  readonly kept: string | null;
  // DEV-001 release 6 staging fixes (F6): the attorney's preferred time
  // zone, or null when none is recorded.
  readonly preferred: string | null;
  readonly zones: readonly string[];
  readonly choose: (zone: string) => void;
};

const ZoneContext = createContext<ZoneContextValue>({
  zone: "UTC",
  kept: null,
  preferred: null,
  zones: ["UTC"],
  choose: () => undefined,
});

export function useZone(): ZoneContextValue {
  return useContext(ZoneContext);
}

// The page's one time zone: the zone the attorney's hours are kept in, or,
// before the attorney has hours, the attorney's preferred time zone, else the
// browser's own zone when it is one the server accepts (display only; the
// server checks the submitted zone).
export function ZoneProvider({
  kept,
  preferred = null,
  zones,
  children,
}: {
  readonly kept: string | null;
  readonly preferred?: string | null;
  readonly zones: readonly string[];
  readonly children: ReactNode;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    if (kept !== null || preferred !== null) {
      setChosen(null);
      return;
    }
    try {
      const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (zones.includes(browser)) {
        setChosen((current) => current ?? browser);
      }
    } catch {
      // UTC stays.
    }
  }, [kept, preferred, zones]);
  const value = useMemo(
    () => ({
      zone: kept ?? chosen ?? preferred ?? "UTC",
      kept,
      preferred,
      zones,
      choose: (zone: string) => setChosen(zone),
    }),
    [kept, preferred, chosen, zones],
  );
  // DEV-001 release 6 staging fixes (P4, F12): the page's one draft.
  return (
    <ZoneContext.Provider value={value}>
      <DraftProvider>{children}</DraftProvider>
    </ZoneContext.Provider>
  );
}

function offsetOf(zone: string, at: number): string {
  try {
    return (
      new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        timeZoneName: "shortOffset",
      })
        .formatToParts(new Date(at))
        .find((part) => part.type === "timeZoneName")?.value ?? ""
    );
  } catch {
    return "";
  }
}

type ZoneChoice = {
  readonly zone: string;
  readonly label: string;
  readonly offset: string;
  readonly search: string;
};

const SHOWN_CHOICES = 40;

// "Your time zone": a searchable list of friendly names ("Eastern Time · New
// York · GMT-5"). Before the attorney has hours a choice only changes the
// zone the forms send; once hours exist, a different zone is confirmed and
// then moves every hour still ahead to it (the same local times).
// DEV-001 release 6 staging fixes (F6): a choice is recorded as the
// attorney's preferred time zone (Rosuno shows their times in it) and moves
// nothing by itself; when the hours are kept in another zone the page says
// so and offers to move them (the same move, after the same confirmation).
export function ZonePicker() {
  const { zone, kept, preferred, zones, choose } = useZone();
  const [savedState, saveAction] = useForm(setPreferredZone);
  const [, startSaving] = useTransition();
  const shown = preferred ?? zone;
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [moving, setMoving] = useState<string | null>(null);
  const [state, formAction, pending] = useDraftForm(moveToZone);
  const input = useRef<HTMLInputElement>(null);
  const [now] = useState(() => Date.now());
  const choices = useMemo<readonly ZoneChoice[]>(
    () =>
      open
        ? zones.map((name) => {
            const label = zoneLabelOf(name, now);
            const offset = offsetOf(name, now);
            return {
              zone: name,
              label,
              offset,
              search: `${label} ${name} ${offset}`.toLowerCase(),
            };
          })
        : [],
    [open, zones, now],
  );
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = choices
    .filter((choice) => words.every((word) => choice.search.includes(word)))
    .slice(0, SHOWN_CHOICES);
  useEffect(() => {
    if (isDone(state)) {
      setMoving(null);
    }
  }, [state]);
  const pick = (name: string) => {
    setOpen(false);
    setQuery("");
    if (name !== preferred) {
      const form = new FormData();
      form.set("timezone", name);
      startSaving(() => saveAction(form));
    }
    if (kept !== null && name !== kept) {
      setMoving(name);
    } else {
      setMoving(null);
      choose(name);
    }
  };
  // The hours are kept in another zone than the preferred one.
  const apart = kept !== null && preferred !== null && preferred !== kept;
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((n) => Math.min(n + 1, Math.max(matches.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((n) => Math.max(n - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const choice = matches[active];
      if (choice !== undefined) {
        pick(choice.zone);
      }
    } else if (event.key === "Escape") {
      setOpen(false);
      setQuery("");
    }
  };
  return (
    <div className="aw-zone">
      <div className="aw-zone-row">
        <span className="xs muted" id={`${id}-label`}>
          Your time zone
        </span>
        <button
          type="button"
          className="aw-zone-btn"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-labelledby={`${id}-label ${id}-value`}
          onClick={() => {
            setOpen((value) => !value);
            setActive(0);
            requestAnimationFrame(() => input.current?.focus());
          }}
        >
          <span id={`${id}-value`} suppressHydrationWarning>
            {zoneLabelOf(shown, now)}
          </span>
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </div>
      {open ? (
        <div className="aw-zone-pop">
          <input
            ref={input}
            className="inp"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-activedescendant={
              matches[active] === undefined ? undefined : `${id}-o${active}`
            }
            aria-autocomplete="list"
            aria-label="Search time zones"
            placeholder="Search a city or time zone"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKey}
          />
          <ul className="aw-zone-list" role="listbox" id={`${id}-list`}>
            {matches.length === 0 ? (
              <li className="xs muted aw-zone-none">No time zone matches.</li>
            ) : (
              matches.map((choice, index) => (
                <li
                  key={choice.zone}
                  id={`${id}-o${index}`}
                  role="option"
                  aria-selected={choice.zone === shown}
                  className={
                    index === active ? "aw-zone-opt on" : "aw-zone-opt"
                  }
                  onMouseEnter={() => setActive(index)}
                  onClick={() => pick(choice.zone)}
                >
                  <span className="sm">{choice.label}</span>
                  <span className="xs subtle">{choice.offset}</span>
                </li>
              ))
            )}
          </ul>
        </div>
      ) : null}
      {apart && moving === null ? (
        <p className="xs muted" role="note">
          {`Your hours are kept in ${zoneLabelOf(kept as string, now)}, not your time zone. `}
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            onClick={() => setMoving(preferred)}
          >
            {`Move my hours to ${zoneLabelOf(preferred as string, now)}`}
          </button>
        </p>
      ) : null}
      {moving === null ? null : (
        <form
          className="aw-zone-move"
          action={formAction}
          aria-label="Move your hours to another time zone"
        >
          <input type="hidden" name="timezone" value={moving} />
          <DraftField />
          <p className="sm">
            {`Your hours are kept in ${kept === null ? "another time zone" : zoneLabelOf(kept, now)} and don’t move on their own. Move them to ${zoneLabelOf(moving, now)}? They keep their times: 9 AM stays 9 AM in the new time zone. Time off and bookings don’t move.`}
          </p>
          <div className="row aw-zone-acts">
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              onClick={() => setMoving(null)}
            >
              Keep {kept === null ? "it" : zoneLabelOf(kept, now)}
            </button>
            <FormSubmit className="btn btn-ink btn-sm" disabled={pending}>
              {pending ? "Moving…" : "Move my hours"}
            </FormSubmit>
          </div>
        </form>
      )}
      <Notice state={savedState} />
      <Notice state={state} />
    </div>
  );
}

// The page header's clock: the time now in the attorney's time zone, with
// its short name and friendly name ("10:15 AM · EST · Eastern Time · New
// York"), from the browser's own clock (display only).
export function ZoneClock() {
  const { zone } = useZone();
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  if (now === null) {
    return null;
  }
  let clock = "";
  try {
    clock = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(now));
  } catch {
    return null;
  }
  return (
    <span className="w-clock aw-clock">
      <span className="sm b num">{clock}</span>
      <span className="xs subtle">{`${zoneShortName(zone, now)} · ${zoneLabelOf(zone, now)}`}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Time choices
// ---------------------------------------------------------------------------

function timeLabel(value: string): string {
  return value === "24:00" ? "Midnight" : clockLabelOf(minutesOf(value) ?? 0);
}

function TimeSelect({
  name,
  label,
  value,
  onChange,
  ends = false,
}: {
  readonly name: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  // An end choice runs from 00:30 to midnight; a start from 00:00 to 23:30.
  readonly ends?: boolean;
}) {
  return (
    <select
      className="selx"
      name={name}
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {[
        ...(ends ? TIME_STEPS.slice(1) : TIME_STEPS.slice(0, -1)),
        // An earlier rule's time between two steps stays choosable.
        ...(TIME_STEPS.includes(value) ? [] : [value]),
      ]
        .sort()
        .map((step) => (
          <option key={step} value={step}>
            {timeLabel(step)}
          </option>
        ))}
    </select>
  );
}

// A pair of choices kept ordered: moving the start past the end moves the
// end 30 minutes after it, and the reverse.
function useRange(from: number, until: number) {
  const [start, setStart] = useState(timeValueOf(from));
  const [end, setEnd] = useState(timeValueOf(until));
  const onStart = (value: string) => {
    setStart(value);
    if ((minutesOf(value) ?? 0) >= (minutesOf(end) ?? 0)) {
      setEnd(timeValueOf((minutesOf(value) ?? 0) + 30));
    }
  };
  const onEnd = (value: string) => {
    setEnd(value);
    if ((minutesOf(value) ?? 0) <= (minutesOf(start) ?? 0)) {
      setStart(timeValueOf((minutesOf(value) ?? 30) - 30));
    }
  };
  return { start, end, onStart, onEnd } as const;
}

// ---------------------------------------------------------------------------
// Weekly hours
// ---------------------------------------------------------------------------

export type WeeklyChip = {
  readonly id: string;
  readonly from: number;
  readonly until: number;
  // The rule's own zone when it is not the attorney's zone.
  readonly zone: string;
  // "from Dec 1" / "until Dec 31", when the rule has dates of its own.
  readonly note: string | null;
};

export type WeeklyRow = {
  readonly weekday: number;
  readonly chips: readonly WeeklyChip[];
};

type RowMode =
  | { readonly kind: "closed" }
  | { readonly kind: "edit"; readonly chip: WeeklyChip }
  | { readonly kind: "add" }
  | { readonly kind: "off" };

const WEEKLY_FIELDS = ["start_time", "end_time"];

function WeekdayRow({ row }: { readonly row: WeeklyRow }) {
  const { zone } = useZone();
  const [mode, setMode] = useState<RowMode>({ kind: "closed" });
  const [last, setLast] = useState<ScheduleActionState>(INITIAL_SCHEDULE_STATE);
  const label = WEEKDAY_LABELS[row.weekday];
  const on = row.chips.length > 0;
  const settled = (state: ScheduleActionState) => {
    setLast(state);
    if (isDone(state)) {
      setMode({ kind: "closed" });
    }
  };
  const now = Date.now();
  return (
    <>
      <div
        className={on ? "w-wr aw-wr2" : "w-wr aw-wr2 closed"}
        id={`weekday-${row.weekday}`}
      >
        <span className="w-wd sm b">{label}</span>
        <button
          type="button"
          className={on ? "switch on" : "switch"}
          role="switch"
          aria-checked={on}
          aria-label={`Open on ${label}s`}
          onClick={() =>
            setMode(
              on
                ? { kind: mode.kind === "off" ? "closed" : "off" }
                : { kind: mode.kind === "add" ? "closed" : "add" },
            )
          }
        ></button>
        <div className="w-wch">
          {row.chips.map((chip) => (
            <button
              type="button"
              key={chip.id}
              className={
                mode.kind === "edit" && mode.chip.id === chip.id
                  ? "w-chip on"
                  : "w-chip"
              }
              aria-pressed={mode.kind === "edit" && mode.chip.id === chip.id}
              aria-label={`Edit ${label} ${rangeLabelOf(chip.from, chip.until)}`}
              onClick={() =>
                setMode(
                  mode.kind === "edit" && mode.chip.id === chip.id
                    ? { kind: "closed" }
                    : { kind: "edit", chip },
                )
              }
            >
              {rangeLabelOf(chip.from, chip.until)}
              {chip.zone === zone ? null : (
                <span className="aw-chipz">{` ${zoneShortName(chip.zone, now)}`}</span>
              )}
              {chip.note === null ? null : (
                <span className="aw-chipz">{` · ${chip.note}`}</span>
              )}
            </button>
          ))}
          {on ? (
            <button
              type="button"
              className="w-add"
              aria-label={`Add hours on ${label}s`}
              aria-expanded={mode.kind === "add"}
              onClick={() =>
                setMode(
                  mode.kind === "add" ? { kind: "closed" } : { kind: "add" },
                )
              }
            >
              +
            </button>
          ) : mode.kind === "add" ? null : (
            <span className="xs subtle">Unavailable</span>
          )}
        </div>
        <span className="w-wt">
          <Notice state={isDone(last) ? last : INITIAL_SCHEDULE_STATE} />
        </span>
      </div>
      {isDone(last) || last.status === "idle" ? null : (
        <div className="aw-wnote">
          <Outcome state={last} />
        </div>
      )}
      {mode.kind === "edit" ? (
        <ChipEditor
          key={mode.chip.id}
          row={row}
          chip={mode.chip}
          onSettled={settled}
          onCancel={() => setMode({ kind: "closed" })}
        />
      ) : null}
      {mode.kind === "add" ? (
        <AddHours
          row={row}
          onSettled={settled}
          onCancel={() => setMode({ kind: "closed" })}
        />
      ) : null}
      {mode.kind === "off" ? (
        <TurnOff
          row={row}
          onSettled={settled}
          onCancel={() => setMode({ kind: "closed" })}
        />
      ) : null}
    </>
  );
}

function useSettled(
  state: ScheduleActionState,
  onSettled: (state: ScheduleActionState) => void,
) {
  const reported = useRef<ScheduleActionState>(state);
  useEffect(() => {
    if (state !== reported.current && state.status !== "idle") {
      reported.current = state;
      onSettled(state);
    }
  }, [state, onSettled]);
}

function ChipEditor({
  row,
  chip,
  onSettled,
  onCancel,
}: {
  readonly row: WeeklyRow;
  readonly chip: WeeklyChip;
  readonly onSettled: (state: ScheduleActionState) => void;
  readonly onCancel: () => void;
}) {
  const { zone } = useZone();
  const label = WEEKDAY_LABELS[row.weekday];
  const range = useRange(chip.from, chip.until);
  const [saved, save, saving] = useDraftForm(replaceWeeklyRule);
  const [copied, copy, copying] = useDraftForm(copyToWeekdays);
  const [removed, remove, removing] = useDraftForm(endAvailabilityRule);
  useSettled(saved, onSettled);
  useSettled(copied, onSettled);
  useSettled(removed, onSettled);
  const busy = saving || copying || removing;
  return (
    <div
      className="w-wed aw-wed2"
      role="group"
      aria-label={`Edit ${label} hours`}
    >
      <form
        className="aw-wedf"
        action={save}
        onReset={keepEntries(WEEKLY_FIELDS)}
      >
        <input type="hidden" name="rule" value={chip.id} />
        <input type="hidden" name="weekday" value={String(row.weekday)} />
        <input type="hidden" name="timezone" value={zone} />
        <DraftField />
        <TimeSelect
          name="start_time"
          label="Start time"
          value={range.start}
          onChange={range.onStart}
        />
        <span className="subtle">to</span>
        <TimeSelect
          name="end_time"
          label="End time"
          value={range.end}
          onChange={range.onEnd}
          ends
        />
        <FormSubmit className="btn btn-ink btn-sm" disabled={busy}>
          {saving ? "Saving…" : "Save"}
        </FormSubmit>
      </form>
      <form action={copy}>
        <input type="hidden" name="weekday" value={String(row.weekday)} />
        <input type="hidden" name="timezone" value={zone} />
        <DraftField />
        <FormSubmit className="link xs" disabled={busy}>
          {copying ? "Copying…" : "Copy to Mon–Fri"}
        </FormSubmit>
      </form>
      <form action={remove}>
        <input type="hidden" name="rule" value={chip.id} />
        <DraftField />
        <FormSubmit className="link xs w-danger" disabled={busy}>
          {removing ? "Removing…" : "Remove"}
        </FormSubmit>
      </form>
      <span className="grow"></span>
      <button type="button" className="btn btn-quiet btn-sm" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

function AddHours({
  row,
  onSettled,
  onCancel,
}: {
  readonly row: WeeklyRow;
  readonly onSettled: (state: ScheduleActionState) => void;
  readonly onCancel: () => void;
}) {
  const { zone } = useZone();
  const label = WEEKDAY_LABELS[row.weekday];
  const last = row.chips[row.chips.length - 1];
  // A new chip starts after the day's last hours, or at 9 AM to 5 PM.
  const from = last === undefined ? 540 : Math.min(last.until + 60, 1380);
  const range = useRange(
    from,
    last === undefined ? 1020 : Math.min(from + 120, 1440),
  );
  const [state, formAction, pending] = useDraftForm(addAvailabilityRule);
  useSettled(state, onSettled);
  return (
    <form
      className="w-wed aw-wed2"
      action={formAction}
      aria-label={`Add hours on ${label}s`}
      onReset={keepEntries(WEEKLY_FIELDS)}
    >
      <input type="hidden" name="kind" value="recurring" />
      <input type="hidden" name="weekday" value={String(row.weekday)} />
      <input type="hidden" name="timezone" value={zone} />
      <input type="hidden" name="effective_from" value="" />
      <input type="hidden" name="effective_until" value="" />
      <DraftField />
      <TimeSelect
        name="start_time"
        label="Start time"
        value={range.start}
        onChange={range.onStart}
      />
      <span className="subtle">to</span>
      <TimeSelect
        name="end_time"
        label="End time"
        value={range.end}
        onChange={range.onEnd}
        ends
      />
      <span className="grow"></span>
      <button type="button" className="btn btn-quiet btn-sm" onClick={onCancel}>
        Cancel
      </button>
      <FormSubmit className="btn btn-ink btn-sm" disabled={pending}>
        {pending ? "Adding…" : `Add ${label} hours`}
      </FormSubmit>
    </form>
  );
}

function TurnOff({
  row,
  onSettled,
  onCancel,
}: {
  readonly row: WeeklyRow;
  readonly onSettled: (state: ScheduleActionState) => void;
  readonly onCancel: () => void;
}) {
  const label = WEEKDAY_LABELS[row.weekday];
  const [state, formAction, pending] = useDraftForm(turnOffWeekday);
  useSettled(state, onSettled);
  return (
    <form
      className="w-wed aw-wed2"
      action={formAction}
      aria-label={`Turn off ${label}s`}
    >
      <input type="hidden" name="weekday" value={String(row.weekday)} />
      <DraftField />
      <span className="sm grow">
        {`Turn off ${label}s? Clients can’t request ${label}s any more. Bookings already made stay.`}
      </span>
      <button type="button" className="btn btn-quiet btn-sm" onClick={onCancel}>
        Keep
      </button>
      <FormSubmit className="btn btn-line btn-sm" disabled={pending}>
        {pending ? "Turning off…" : `Turn off ${label}s`}
      </FormSubmit>
    </form>
  );
}

export function WeeklyHours({ rows }: { readonly rows: readonly WeeklyRow[] }) {
  return (
    <div className="w-wk">
      {rows.map((row) => (
        <WeekdayRow key={row.weekday} row={row} />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The date editor
// ---------------------------------------------------------------------------

export type DateExtra = {
  readonly id: string;
  readonly from: number;
  readonly until: number;
};

const TASKS: readonly (readonly [DayTask, string])[] = Object.freeze([
  ["set", "Set hours"],
  ["extra", "Add extra hours"],
  ["off", "Add time off"],
]);

const DATE_FIELDS = ["start_time", "end_time", "all_day", "through"];

// The selected date's editor (Attorney.dc.html 526-551). The three tasks
// post the composed "Set hours" change, the existing one-date opening, and
// the "Add time off" change; "After this change" shows what clients could
// request that day as the database combines it (display only).
export function DateEditor({
  date,
  weekday,
  plan,
  extras,
}: {
  readonly date: string;
  readonly weekday: number;
  readonly plan: DayPlan;
  readonly extras: readonly DateExtra[];
}) {
  const { zone } = useZone();
  const [task, setTask] = useState<DayTask>("set");
  const [allDay, setAllDay] = useState(true);
  const [through, setThrough] = useState(date);
  const first = plan.open[0]?.[0] ?? 540;
  const lastEnd = plan.open[plan.open.length - 1]?.[1] ?? 1020;
  const range = useRange(first, lastEnd > first ? lastEnd : first + 480);
  const [setState, setAction, setting] = useDraftForm(setHoursOnDate);
  const [extraState, extraAction, adding] = useDraftForm(addAvailabilityRule);
  const [offState, offAction, offing] = useDraftForm(addTimeOff);
  const from = minutesOf(range.start) ?? 0;
  const until = minutesOf(range.end) ?? 0;
  const after = afterTaskOf(plan, task, from, until, task === "off" && allDay);
  const same =
    spansText(after) === spansText(plan.open) &&
    !(task === "off" && allDay && through !== date);
  const state =
    task === "set" ? setState : task === "extra" ? extraState : offState;
  const pending = setting || adding || offing;
  const label = WEEKDAY_LABELS[weekday];
  const hint =
    task === "set"
      ? `Clients can request only these hours on this date. Other ${label}s keep your weekly hours.`
      : task === "extra"
        ? `Adds hours on this date only, on top of your ${label} hours.`
        : "Clients can’t request times in your time off. Bookings already made stay.";
  const action =
    task === "set" ? setAction : task === "extra" ? extraAction : offAction;
  const submitLabel =
    task === "set"
      ? setting
        ? "Saving…"
        : "Set these hours"
      : task === "extra"
        ? adding
          ? "Adding…"
          : "Add extra hours"
        : offing
          ? "Adding…"
          : "Add time off";
  return (
    <>
      <div className="w-tasks" role="group" aria-label="Change this date">
        {TASKS.map(([key, text]) => (
          <button
            type="button"
            key={key}
            className={task === key ? "on" : undefined}
            aria-pressed={task === key}
            onClick={() => setTask(key)}
          >
            {text}
          </button>
        ))}
      </div>
      <form
        className="w-avform"
        action={action}
        onReset={keepEntries(DATE_FIELDS)}
      >
        <p className="xs muted">{hint}</p>
        <input type="hidden" name="date" value={date} />
        <input type="hidden" name="timezone" value={zone} />
        <DraftField />
        {task === "extra" ? (
          <input type="hidden" name="kind" value="one_time" />
        ) : null}
        {task === "off" ? (
          <div className="w-offrow">
            <label className="check">
              <input
                type="checkbox"
                name="all_day"
                checked={allDay}
                onChange={(event) => setAllDay(event.target.checked)}
              />
              <span>All day</span>
            </label>
            {allDay ? (
              <label className="w-thru xs muted">
                through
                <input
                  className="inp"
                  type="date"
                  name="through"
                  value={through}
                  min={date}
                  onChange={(event) => setThrough(event.target.value || date)}
                  aria-label="Last day off"
                />
              </label>
            ) : null}
          </div>
        ) : null}
        {task !== "off" || !allDay ? (
          <div className="w-tsel">
            <TimeSelect
              name="start_time"
              label={task === "off" ? "Off from" : "From"}
              value={range.start}
              onChange={range.onStart}
            />
            <span className="subtle">to</span>
            <TimeSelect
              name="end_time"
              label={task === "off" ? "Off until" : "To"}
              value={range.end}
              onChange={range.onEnd}
              ends
            />
          </div>
        ) : null}
        <div className={same ? "w-after same" : "w-after"} aria-live="polite">
          <span className="xs muted">After this change</span>
          <b className="sm">
            {same
              ? "No change yet — choose the hours above"
              : after.length === 0
                ? task === "off" && allDay && through !== date
                  ? "No hours on these days"
                  : "No hours — clients can’t request this day"
                : `Clients can request ${spansText(after)}`}
          </b>
        </div>
        <Outcome state={state} />
        <FormSubmit className="btn btn-ink w-full" disabled={pending || same}>
          {submitLabel}
        </FormSubmit>
      </form>
      <DateRemovals plan={plan} extras={extras} weekday={weekday} />
    </>
  );
}

function DateRemovals({
  plan,
  extras,
  weekday,
}: {
  readonly plan: DayPlan;
  readonly extras: readonly DateExtra[];
  readonly weekday: number;
}) {
  const removable = plan.offItems.filter((item) => item.removable);
  return (
    <div className="aw-dshort">
      {removable.map((item) => (
        <RemoveBlackoutForm
          key={item.id}
          blackoutId={item.id}
          label={`Remove time off ${item.from === 0 && item.until === 1440 ? "(all day)" : rangeLabelOf(item.from, item.until)}`}
        />
      ))}
      {extras.map((extra) => (
        <EndRuleForm
          key={extra.id}
          ruleId={extra.id}
          label={`Remove extra hours ${rangeLabelOf(extra.from, extra.until)}`}
        />
      ))}
      <a className="link xs" href={`#weekday-${weekday}`}>
        {`Change every ${WEEKDAY_LABELS[weekday]} instead`}
      </a>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Single removals (draft changes: the existing actions compute them)
// ---------------------------------------------------------------------------

export function EndRuleForm({
  ruleId,
  label = "Remove",
}: {
  readonly ruleId: string;
  readonly label?: string;
}) {
  const [state, formAction, pending] = useDraftForm(endAvailabilityRule);
  return (
    <form action={formAction} className="aw-rmform">
      <input type="hidden" name="rule" value={ruleId} />
      <DraftField />
      <FormSubmit className="link xs w-danger" disabled={pending}>
        {pending ? "Removing…" : label}
      </FormSubmit>
      <Notice state={state} />
    </form>
  );
}

export function RemoveBlackoutForm({
  blackoutId,
  label = "Remove",
}: {
  readonly blackoutId: string;
  readonly label?: string;
}) {
  const [state, formAction, pending] = useDraftForm(deleteBlackout);
  return (
    <form action={formAction} className="aw-rmform">
      <input type="hidden" name="blackout" value={blackoutId} />
      <DraftField />
      <FormSubmit className="link xs w-danger" disabled={pending}>
        {pending ? "Removing…" : label}
      </FormSubmit>
      <Notice state={state} />
    </form>
  );
}

// DEV-001: the button is disabled while turning Talk Now on is not available
// to this account (a profile not approved yet, or Talk Now not set up for the
// platform); turning it off is always offered. The server decides again on
// every submission.
export function InstantForm({
  on,
  available,
}: {
  readonly on: boolean;
  readonly available: boolean;
}) {
  const [state, formAction, pending] = useForm(setInstantMode);
  return (
    <form action={formAction} className="aw-instant">
      <Outcome state={state} />
      <input type="hidden" name="instant" value={on ? "off" : "on"} />
      <FormSubmit
        className={on ? "btn btn-line btn-sm" : "btn btn-ink btn-sm"}
        disabled={pending || !available}
      >
        {on ? "Turn Talk Now off" : "Turn Talk Now on"}
      </FormSubmit>
    </form>
  );
}

// ---------------------------------------------------------------------------
// DEV-001 release 6 staging fixes (P4; Attorney.dc.html Response hours): the
// attorney's own response hours and booking settings
// ---------------------------------------------------------------------------

const RESPONSE_DAYS: readonly (readonly [string, string])[] = Object.freeze([
  ["mon", "Monday"],
  ["tue", "Tuesday"],
  ["wed", "Wednesday"],
  ["thu", "Thursday"],
  ["fri", "Friday"],
  ["sat", "Saturday"],
  ["sun", "Sunday"],
]);

type EditableSpans = Record<string, (readonly [string, string])[]>;

function copySpans(spans: WeeklySpans | null): EditableSpans {
  const out: EditableSpans = {};
  for (const [day] of RESPONSE_DAYS) {
    out[day] = [...(spans?.[day] ?? [])];
  }
  return out;
}

function nextSpan(spans: readonly (readonly [string, string])[]) {
  const last = spans[spans.length - 1]?.[1] ?? "08:00";
  const start = last >= "23:00" ? "23:00" : last;
  const at = TIME_STEPS.indexOf(start);
  const end = TIME_STEPS[Math.min(at + 4, TIME_STEPS.length - 1)] ?? "24:00";
  return [start, end] as const;
}

export function ResponseHoursForm({
  initial,
  confirmed,
}: {
  // The attorney's confirmed hours, else the suggestion (prefilled).
  readonly initial: WeeklySpans | null;
  readonly confirmed: boolean;
}) {
  const [state, formAction, pending] = useForm(confirmOwnResponseHours);
  const [spans, setSpans] = useState<EditableSpans>(() => copySpans(initial));
  const setDay = (day: string, next: (readonly [string, string])[]) =>
    setSpans((current) => ({ ...current, [day]: next }));
  const value: Record<string, (readonly [string, string])[]> = {};
  for (const [day] of RESPONSE_DAYS) {
    if ((spans[day] ?? []).length > 0) {
      value[day] = spans[day];
    }
  }
  return (
    <form action={formAction} className="aw-rsp-form">
      <input
        type="hidden"
        name="response_hours"
        value={JSON.stringify(value)}
      />
      <div className="aw-rsp-days">
        {RESPONSE_DAYS.map(([day, label]) => {
          const list = spans[day] ?? [];
          return (
            <div className="aw-rsp-day row" key={day}>
              <span className="sm b aw-rsp-dname">{label}</span>
              {list.length === 0 ? (
                <span className="xs muted">Unavailable</span>
              ) : null}
              {list.map((span, index) => (
                <span className="aw-rsp-span row" key={`${day}-${index}`}>
                  <TimeSelect
                    name={`${day}-${index}-start`}
                    label={`${label} span ${index + 1} start`}
                    value={span[0]}
                    onChange={(start) =>
                      setDay(
                        day,
                        list.map((entry, i) =>
                          i === index ? ([start, entry[1]] as const) : entry,
                        ),
                      )
                    }
                  />
                  <span className="xs muted">to</span>
                  <TimeSelect
                    name={`${day}-${index}-end`}
                    label={`${label} span ${index + 1} end`}
                    value={span[1]}
                    ends
                    onChange={(end) =>
                      setDay(
                        day,
                        list.map((entry, i) =>
                          i === index ? ([entry[0], end] as const) : entry,
                        ),
                      )
                    }
                  />
                  <button
                    type="button"
                    className="link xs w-danger"
                    aria-label={`Remove ${label} span ${index + 1}`}
                    onClick={() =>
                      setDay(
                        day,
                        list.filter((_, i) => i !== index),
                      )
                    }
                  >
                    Remove
                  </button>
                </span>
              ))}
              {list.length < 4 ? (
                <button
                  type="button"
                  className="link xs"
                  onClick={() => setDay(day, [...list, nextSpan(list)])}
                >
                  {list.length === 0 ? "Add hours" : "Add more"}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      <p className="xs muted">
        With no response hours, you won&rsquo;t receive scheduled requests. Talk
        Now isn&rsquo;t affected.
      </p>
      <Outcome state={state} />
      <FormSubmit className="btn btn-ink btn-sm" disabled={pending}>
        {pending
          ? "Saving…"
          : confirmed
            ? "Save response hours"
            : "Confirm response hours"}
      </FormSubmit>
    </form>
  );
}

function durationLabel(seconds: number): string {
  if (seconds === 0) {
    return "None";
  }
  if (seconds % 86400 === 0) {
    const days = seconds / 86400;
    return `${days} ${days === 1 ? "day" : "days"}`;
  }
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  const minutes = Math.round(seconds / 60);
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

export function settingValueText(choice: SettingChoice): string {
  const values = choice.policyValues.filter(
    (value): value is number => value !== null,
  );
  if (values.length === 0) {
    return "None";
  }
  return values.map(durationLabel).join(" or ");
}

const SETTING_ROWS: readonly {
  readonly kind: "preparation" | "recovery" | "notice";
  readonly title: string;
  readonly note: string | null;
}[] = Object.freeze([
  {
    kind: "preparation",
    title: "Preparation before each consultation",
    note: "Clients can’t book into this time.",
  },
  {
    kind: "recovery",
    title: "Recovery after each consultation",
    note: null,
  },
  {
    kind: "notice",
    title: "Minimum notice",
    note: "How close to the start a client can request a time.",
  },
]);

export function BookingSettingsForm({
  choices,
  horizon,
}: {
  readonly choices: Readonly<
    Record<"preparation" | "recovery" | "notice", SettingChoice>
  >;
  readonly horizon: string;
}) {
  const [state, formAction, pending] = useForm(saveBookingSettings);
  const editable = SETTING_ROWS.some(
    (row) => choices[row.kind].options !== null,
  );
  return (
    <form action={formAction} className="aw-rsp-setform">
      {SETTING_ROWS.map((row) => {
        const choice = choices[row.kind];
        return (
          <div className="set-row" key={row.kind}>
            <div>
              <p className="sm b">{row.title}</p>
              {row.note === null ? null : (
                <p className="xs muted">{row.note}</p>
              )}
            </div>
            {choice.options === null ? (
              <>
                <input type="hidden" name={row.kind} value="policy" />
                <span className="sm">{settingValueText(choice)}</span>
              </>
            ) : (
              <select
                // Keyed on the saved value: React resets an uncontrolled form
                // to its first defaults after the action, so without a new
                // key the select showed the old value until a reload.
                key={`${row.kind}:${choice.current ?? "policy"}`}
                className="selx"
                name={row.kind}
                aria-label={row.title}
                defaultValue={
                  choice.current !== null &&
                  choice.options.includes(choice.current)
                    ? String(choice.current)
                    : "policy"
                }
              >
                <option value="policy">{`Rosuno’s setting (${settingValueText(choice)})`}</option>
                {choice.options.map((value) => (
                  <option key={value} value={String(value)}>
                    {durationLabel(value)}
                  </option>
                ))}
              </select>
            )}
          </div>
        );
      })}
      <div className="set-row">
        <div>
          <p className="sm b">How far ahead clients can book</p>
        </div>
        <span className="sm">{horizon}</span>
      </div>
      <Outcome state={state} />
      {editable ? (
        <FormSubmit className="btn btn-line btn-sm" disabled={pending}>
          {pending ? "Saving…" : "Save booking settings"}
        </FormSubmit>
      ) : null}
    </form>
  );
}

// Re-exported for the page's lists.
export type { Span };

// ---------------------------------------------------------------------------
// DEV-001 release 6 staging fixes (P4, F12; ATT publish dialog): the draft's
// badge and "Publish changes". The dialog lists the changes and the
// overlaps the database finds (attorney_availability_impacts), then sends the
// whole draft once (attorney_publish_availability_set). A refusal names the
// refused change and keeps the draft; nothing was applied.
// ---------------------------------------------------------------------------

const IDLE_IMPACTS: ImpactsState = Object.freeze({ status: "idle" });

function whenText(at: string, zone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(at));
  } catch {
    return at;
  }
}

export function PublishBar() {
  const { entries, clear } = useContext(DraftContext);
  const { zone } = useZone();
  const [open, setOpen] = useState(false);
  const [impacts, preview, previewing] = useActionState(
    previewChanges,
    IDLE_IMPACTS,
  );
  const [published, publish, publishing] = useForm(publishChanges);
  const [, startPreview] = useTransition();
  const operations = useMemo(
    () => JSON.stringify(entries.flatMap((entry) => entry.operations)),
    [entries],
  );
  const done = useRef<ScheduleActionState>(published);
  useEffect(() => {
    if (published !== done.current) {
      done.current = published;
      if (
        published.status === "outcome" &&
        published.outcome === "changes_published"
      ) {
        clear();
        setOpen(false);
      }
    }
  }, [published, clear]);
  if (entries.length === 0) {
    return published.status === "idle" ? null : <Notice state={published} />;
  }
  const openDialog = () => {
    setOpen(true);
    const form = new FormData();
    form.set("operations", operations);
    startPreview(() => preview(form));
  };
  return (
    <div className="aw-publish" role="region" aria-label="Unpublished changes">
      <div className="row">
        <span className="badge">{unpublishedBadgeText(entries.length)}</span>
        <span className="grow"></span>
        <button type="button" className="btn btn-quiet btn-sm" onClick={clear}>
          Discard
        </button>
        <button
          type="button"
          className="btn btn-ink btn-sm"
          onClick={openDialog}
        >
          Publish changes
        </button>
      </div>
      {open ? (
        <div
          className="aw-publish-dialog"
          role="dialog"
          aria-modal="false"
          aria-labelledby="publish-title"
        >
          <h3 className="w-h3" id="publish-title">
            {PUBLISH_DIALOG_TITLE}
          </h3>
          <ul className="sm">
            {entries.map((entry, index) => (
              <li key={index}>{entry.label}</li>
            ))}
          </ul>
          {previewing ? (
            <p className="xs muted">Checking your bookings and requests…</p>
          ) : impacts.status === "impacts" && impacts.impacts.length > 0 ? (
            <>
              <p className="sm b">Overlaps to know about</p>
              <ul className="sm">
                {impacts.impacts.map((impact) => (
                  <li key={`${impact.kind}-${impact.startsAt}`}>
                    {impactLineText(
                      impact.kind,
                      whenText(impact.startsAt, zone),
                    )}
                  </li>
                ))}
              </ul>
            </>
          ) : impacts.status !== "idle" && impacts.status !== "impacts" ? (
            <p className="xs muted">
              Your bookings and requests couldn’t be checked right now.
            </p>
          ) : null}
          <p className="xs muted">{PUBLISH_NEVER_MOVED}</p>
          <form action={publish} className="row">
            <input type="hidden" name="operations" value={operations} />
            <span className="grow"></span>
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              onClick={() => setOpen(false)}
            >
              Keep editing
            </button>
            <FormSubmit className="btn btn-ink btn-sm" disabled={publishing}>
              {publishing ? "Publishing…" : "Publish changes"}
            </FormSubmit>
          </form>
          {published.status === "idle" ? null : <Outcome state={published} />}
        </div>
      ) : null}
    </div>
  );
}
