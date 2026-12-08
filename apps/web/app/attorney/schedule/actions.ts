"use server";

// Attorney schedule server actions (MVP-001 S4).
//
// Each action first asks the step-up gate (MVP-001 S2); a session that is not
// stepped up gets one fixed refusal and nothing is handed to the use case.
// Otherwise it hands the submitted form and this request's trusted ports to
// the application boundary, which re-establishes the attorney principal on
// the server and calls one database function through the request's own
// session; the database decides again. Next.js accepts these only as POST
// requests and applies its Server Action origin checks. The previous state
// comes back from the browser and is never read. Nothing the caller sends
// chooses an identity, profile, deadline or availability: a submitted id only
// names which of the attorney's own rules or Blackouts a change concerns.

import { revalidatePath } from "next/cache";

import {
  chooseTimeZone,
  closeWeekday,
  confirmResponseHours,
  copyWeeklyHours,
  createAvailabilityRule,
  createBlackout,
  createTimeOff,
  deactivateAvailabilityRule,
  moveScheduleZone,
  previewAvailabilityImpacts,
  publishAvailability,
  removeBlackout,
  replaceWeeklyHours,
  saveSchedulingSettings,
  setDateHours,
  switchInstantMode,
  type ImpactsState,
  type ScheduleActionState,
} from "../../../src/application/attorney-schedule.ts";
import { ATTORNEY_SCHEDULE_SOURCES } from "../../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";
import { SINGLE_FACTOR_SCOPE } from "../../../src/application/session-assurance.ts";
import { stepUpRefusal } from "../../account/gate.ts";

type Refusal = NonNullable<Awaited<ReturnType<typeof stepUpRefusal>>>;

// DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): weekly hours and time
// off are account preparation, which a never-enrolled account may change at
// single-factor assurance (scope); Talk Now's switch is not (no scope).
// Pass 18a (security review L2): the scope is opt-in: each preparation
// action names it, and an action that names none is gated at aal2.
async function gated<State extends { readonly status: string }>(
  operation: () => Promise<State>,
  scope: typeof SINGLE_FACTOR_SCOPE | null = null,
): Promise<State | Refusal> {
  const refusal = await stepUpRefusal("attorney", scope ?? undefined);
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation();
  if (state.status === "outcome") {
    revalidatePath("/attorney/schedule");
  }
  return state;
}

export async function addAvailabilityRule(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => createAvailabilityRule(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

export async function endAvailabilityRule(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => deactivateAvailabilityRule(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

export async function addBlackout(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => createBlackout(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

export async function deleteBlackout(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => removeBlackout(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

export async function setInstantMode(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(() => switchInstantMode(ATTORNEY_SCHEDULE_SOURCES, formData));
}

// DEV-001 release 4 (pass 14b; Attorney.dc.html Availability & pricing):
// the availability tool's composed changes, each a sequence of the existing
// schedule writes (create a rule, end a rule, add time off) decided again by
// the database one by one: editing a weekly chip, turning a weekday off,
// "Copy to Mon–Fri", "Set hours" on a date, "Add time off" on a date, and
// moving the hours to the attorney's time zone.
export async function replaceWeeklyRule(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => replaceWeeklyHours(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

export async function turnOffWeekday(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => closeWeekday(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

export async function copyToWeekdays(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => copyWeeklyHours(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

export async function setHoursOnDate(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => setDateHours(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

export async function addTimeOff(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => createTimeOff(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

export async function moveToZone(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => moveScheduleZone(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

// DEV-001 release 6 staging fixes (F6): the attorney's preferred time zone,
// chosen on the schedule page. It records the preference only; the hours
// keep their own zone (moveToZone moves them, asked separately).
export async function setPreferredZone(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => chooseTimeZone(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

// DEV-001 release 6 staging fixes (F6): the browser's own zone, saved once
// when an attorney with no preferred time zone opens their workspace (only
// if none is recorded by then; the database never replaces one), through the
// same gate as every preparation action.
export async function saveBrowserZone(
  formData: FormData,
): Promise<ScheduleActionState | Refusal> {
  const form = new FormData();
  form.set("timezone", String(formData.get("timezone") ?? ""));
  form.set("automatic", "on");
  return gated(
    () => chooseTimeZone(ATTORNEY_SCHEDULE_SOURCES, form),
    SINGLE_FACTOR_SCOPE,
  );
}

// DEV-001 release 6 (pass 17a): the heartbeat (the server observes this
// session) and the listing status (whether the profile is listed in at least
// one jurisdiction, for the Talk Now switch) are asked by the workspace
// presence's one call per tick (presenceTick, ../requests/actions.ts),
// through the same gate and the same use cases.

// DEV-001 release 6 staging fixes (P4): the attorney's own booking settings
// and response hours (account preparation, as the weekly hours are).
export async function saveBookingSettings(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => saveSchedulingSettings(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

export async function confirmOwnResponseHours(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => confirmResponseHours(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

// DEV-001 release 6 staging fixes (P4, F12): the draft's overlaps (a read)
// and its publication as one set (account preparation, as the weekly hours
// are).
export async function previewChanges(
  _previous: ImpactsState | Refusal,
  formData: FormData,
): Promise<ImpactsState | Refusal> {
  return gated(
    () => previewAvailabilityImpacts(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}

export async function publishChanges(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(
    () => publishAvailability(ATTORNEY_SCHEDULE_SOURCES, formData),
    SINGLE_FACTOR_SCOPE,
  );
}
