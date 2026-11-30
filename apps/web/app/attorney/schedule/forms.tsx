"use client";

// Attorney schedule forms (MVP-001 S4).
//
// Each form posts to its server action and shows only the fixed message for
// the state that action returns. The server decides afresh on every
// submission. Hidden fields only name which of the attorney's own rules or
// Blackouts a form concerns; the server checks that ownership itself. Plain
// entries are kept when React resets a form after a refused submission
// (MVP-001 D-2).

import { useActionState, useEffect, useState } from "react";

import {
  INITIAL_SCHEDULE_STATE,
  type ScheduleActionState,
} from "../../../src/application/attorney-schedule.ts";
import {
  Alert,
  Button,
  Cluster,
  SelectField,
  Stack,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import { keepEntries } from "../../../src/presentation/form-entries.ts";
import {
  OUTCOME_MESSAGES,
  WEEKDAY_LABELS,
} from "../../../src/presentation/schedule-labels.ts";
import {
  addAvailabilityRule,
  addBlackout,
  deleteBlackout,
  endAvailabilityRule,
  setInstantMode,
} from "./actions.ts";

type Action = (
  previous: ScheduleActionState,
  formData: FormData,
) => Promise<ScheduleActionState>;

function useForm(action: Action) {
  return useActionState(action, INITIAL_SCHEDULE_STATE);
}

function errorsOf(state: ScheduleActionState, field: string) {
  return state.status === "invalid" ? state.fieldErrors[field] : undefined;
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
        <Alert tone="error" title="Check the form" role="alert">
          {state.fieldErrors.submit?.[0] ??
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

function ZoneOptions({ zones }: { readonly zones: readonly string[] }) {
  return (
    <>
      {zones.map((zone) => (
        <option key={zone} value={zone}>
          {zone}
        </option>
      ))}
    </>
  );
}

type ZoneProps = {
  readonly zones: readonly string[];
  readonly defaultZone: string;
  // DEV-001 pass 3 (N-A4): no availability recorded yet, so the zone starts
  // at the browser's own zone when it is one of those offered.
  readonly firstUse?: boolean;
};

// DEV-001 pass 3 (N-A4; design section 1.10): the zone the select starts
// at: the server's default, or on first use the browser's own zone when it
// is offered (display only; the server checks the submitted zone).
function useStartZone(
  zones: readonly string[],
  defaultZone: string,
  firstUse: boolean,
): string {
  const [zone, setZone] = useState(defaultZone);
  useEffect(() => {
    if (!firstUse) {
      return;
    }
    try {
      const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (zones.includes(browser)) {
        setZone(browser);
      }
    } catch {
      // The server's default stays.
    }
  }, [zones, firstUse]);
  return zone;
}

export const DST_NOTE =
  "Hours that cross a daylight-saving change aren\u2019t offered on that date.";

// DEV-001 pass 11 (PASS3 A-AVL-1; Attorney.dc.html Weekly hours "+"): the
// weekly hours of one weekday, opened from that weekday's own "+" (the
// weekday and the weekly kind are the row's own, as hidden fields; the
// server checks every field again).
export function WeeklyHoursForm({
  weekday,
  zones,
  defaultZone,
  firstUse = false,
}: ZoneProps & { readonly weekday: number }) {
  const [state, formAction, pending] = useForm(addAvailabilityRule);
  const startZone = useStartZone(zones, defaultZone, firstUse);
  const id = (name: string) => `rule-${weekday}-${name}`;
  return (
    <form
      action={formAction}
      onReset={keepEntries([
        "timezone",
        "start_time",
        "end_time",
        "effective_from",
        "effective_until",
      ])}
    >
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="kind" value="recurring" />
        <input type="hidden" name="weekday" value={String(weekday)} />
        <TextField
          id={id("start")}
          name="start_time"
          type="time"
          label="From (local time)"
          required
          errors={errorsOf(state, "start_time")}
        />
        <TextField
          id={id("end")}
          name="end_time"
          type="time"
          label="Until (local time)"
          required
          errors={errorsOf(state, "end_time")}
        />
        <SelectField
          key={startZone}
          id={id("timezone")}
          name="timezone"
          label="Time zone"
          hint={DST_NOTE}
          defaultValue={startZone}
          errors={errorsOf(state, "timezone")}
        >
          <ZoneOptions zones={zones} />
        </SelectField>
        <TextField
          id={id("effective-from")}
          name="effective_from"
          type="date"
          label="First date (empty means today)"
          errors={errorsOf(state, "effective_from")}
        />
        <TextField
          id={id("effective-until")}
          name="effective_until"
          type="date"
          label="Last date (optional)"
          errors={errorsOf(state, "effective_until")}
        />
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            {`Add ${WEEKDAY_LABELS[weekday]} hours`}
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

// DEV-001 pass 11 (PASS3 A-AVL-1): one date opened on its own, apart from the
// weekly hours (the single-date kind is the form's own hidden field).
export function SpecificDateForm({
  zones,
  defaultZone,
  firstUse = false,
}: ZoneProps) {
  const [state, formAction, pending] = useForm(addAvailabilityRule);
  const startZone = useStartZone(zones, defaultZone, firstUse);
  return (
    <form
      action={formAction}
      onReset={keepEntries(["timezone", "date", "start_time", "end_time"])}
    >
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="kind" value="one_time" />
        <TextField
          id="date-rule-date"
          name="date"
          type="date"
          label="Date"
          required
          errors={errorsOf(state, "date")}
        />
        <TextField
          id="date-rule-start"
          name="start_time"
          type="time"
          label="From (local time)"
          required
          errors={errorsOf(state, "start_time")}
        />
        <TextField
          id="date-rule-end"
          name="end_time"
          type="time"
          label="Until (local time)"
          required
          errors={errorsOf(state, "end_time")}
        />
        <SelectField
          key={startZone}
          id="date-rule-timezone"
          name="timezone"
          label="Time zone"
          hint={DST_NOTE}
          defaultValue={startZone}
          errors={errorsOf(state, "timezone")}
        >
          <ZoneOptions zones={zones} />
        </SelectField>
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            Open this date
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function EndRuleForm({ ruleId }: { readonly ruleId: string }) {
  const [state, formAction, pending] = useForm(endAvailabilityRule);
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="rule" value={ruleId} />
        <Cluster>
          <Button variant="secondary" type="submit" disabled={pending}>
            Remove
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function BlackoutForm({
  zones,
  defaultZone,
  firstUse = false,
}: ZoneProps) {
  const startZone = useStartZone(zones, defaultZone, firstUse);
  const [state, formAction, pending] = useForm(addBlackout);
  return (
    <form
      action={formAction}
      onReset={keepEntries([
        "timezone",
        "start_date",
        "start_time",
        "end_date",
        "end_time",
      ])}
    >
      <Stack>
        <Outcome state={state} />
        <SelectField
          key={startZone}
          id="blackout-timezone"
          name="timezone"
          label="Time zone"
          defaultValue={startZone}
          errors={errorsOf(state, "timezone")}
        >
          <ZoneOptions zones={zones} />
        </SelectField>
        <TextField
          id="blackout-start-date"
          name="start_date"
          type="date"
          label="Starts on"
          required
          errors={errorsOf(state, "start_date")}
        />
        <TextField
          id="blackout-start-time"
          name="start_time"
          type="time"
          label="Starts at (local time)"
          required
          errors={errorsOf(state, "start_time")}
        />
        <TextField
          id="blackout-end-date"
          name="end_date"
          type="date"
          label="Ends on"
          required
          errors={errorsOf(state, "end_date")}
        />
        <TextField
          id="blackout-end-time"
          name="end_time"
          type="time"
          label="Ends at (local time)"
          required
          errors={errorsOf(state, "end_time")}
        />
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            Add blackout
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function RemoveBlackoutForm({
  blackoutId,
}: {
  readonly blackoutId: string;
}) {
  const [state, formAction, pending] = useForm(deleteBlackout);
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="blackout" value={blackoutId} />
        <Cluster>
          <Button variant="secondary" type="submit" disabled={pending}>
            Remove
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

// DEV-001: the button is disabled while turning Instant mode on is not
// available to this account (a profile not approved yet, or Instant mode not
// configured for the platform); turning it off is always offered. The server
// decides again on every submission.
export function InstantForm({
  on,
  available,
}: {
  readonly on: boolean;
  readonly available: boolean;
}) {
  const [state, formAction, pending] = useForm(setInstantMode);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="instant" value={on ? "off" : "on"} />
        <Cluster>
          <Button
            variant="primary"
            type="submit"
            disabled={pending || !available}
          >
            {on ? "Turn Instant mode off" : "Turn Instant mode on"}
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}
