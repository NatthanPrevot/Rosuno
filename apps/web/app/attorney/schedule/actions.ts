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
// names which of the attorney's own rules or Blackouts a change concerns, and
// the heartbeat sends nothing at all.

import { revalidatePath } from "next/cache";

import {
  closeWeekday,
  copyWeeklyHours,
  createAvailabilityRule,
  createBlackout,
  createTimeOff,
  deactivateAvailabilityRule,
  moveScheduleZone,
  observeScheduleSession,
  removeBlackout,
  replaceWeeklyHours,
  setDateHours,
  switchInstantMode,
  type HeartbeatState,
  type ScheduleActionState,
} from "../../../src/application/attorney-schedule.ts";
import {
  resolveListingStatus,
  type ListingStatusState,
} from "../../../src/application/attorney-listing.ts";
import { ATTORNEY_PROFESSIONAL_SOURCES } from "../../../src/infrastructure/professional/attorney-professional-adapter.ts";
import { ATTORNEY_SCHEDULE_SOURCES } from "../../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";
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
  if (state.status === "outcome") {
    revalidatePath("/attorney/schedule");
  }
  return state;
}

export async function addAvailabilityRule(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(() =>
    createAvailabilityRule(ATTORNEY_SCHEDULE_SOURCES, formData),
  );
}

export async function endAvailabilityRule(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(() =>
    deactivateAvailabilityRule(ATTORNEY_SCHEDULE_SOURCES, formData),
  );
}

export async function addBlackout(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(() => createBlackout(ATTORNEY_SCHEDULE_SOURCES, formData));
}

export async function deleteBlackout(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(() => removeBlackout(ATTORNEY_SCHEDULE_SOURCES, formData));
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
  return gated(() => replaceWeeklyHours(ATTORNEY_SCHEDULE_SOURCES, formData));
}

export async function turnOffWeekday(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(() => closeWeekday(ATTORNEY_SCHEDULE_SOURCES, formData));
}

export async function copyToWeekdays(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(() => copyWeeklyHours(ATTORNEY_SCHEDULE_SOURCES, formData));
}

export async function setHoursOnDate(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(() => setDateHours(ATTORNEY_SCHEDULE_SOURCES, formData));
}

export async function addTimeOff(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(() => createTimeOff(ATTORNEY_SCHEDULE_SOURCES, formData));
}

export async function moveToZone(
  _previous: ScheduleActionState,
  formData: FormData,
): Promise<ScheduleActionState> {
  return gated(() => moveScheduleZone(ATTORNEY_SCHEDULE_SOURCES, formData));
}

// The heartbeat: asks the server to observe this session. It reads nothing
// from the browser and changes no page.
export async function observeSession(): Promise<HeartbeatState> {
  return gated(() => observeScheduleSession(ATTORNEY_SCHEDULE_SOURCES));
}

// DEV-001 release 4: whether the attorney's profile is listed in at least one
// jurisdiction now (the attorney's own listing readiness read), for the
// workspace's Talk Now switch. It reads nothing from the browser and changes
// nothing; turning Talk Now on stays the database's own decision.
export async function listingStatus(): Promise<ListingStatusState> {
  return gated(() => resolveListingStatus(ATTORNEY_PROFESSIONAL_SOURCES));
}
