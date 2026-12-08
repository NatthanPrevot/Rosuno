"use client";

// The person's own preference forms (DEV-001 release 6 staging fixes, P4;
// Client.dc.html Settings › Notifications and My profile, Attorney.dc.html
// Settings & help › Notifications).
//
// Each form posts to the server action its page hands it and shows only the
// fixed message for the state that action returns; the server re-establishes
// the person and the database decides and audits every change.
// PreferenceSwitch is the design's switch row (one optional notification, on
// or off; the switch posts the opposite of its state). ZoneChooser chooses
// the client's preferred time zone. BrowserZoneDefault saves the browser's
// own zone once, after the page has rendered, for a client with none
// recorded (the F6 pattern: the server records it only while none is
// recorded, so a zone the client chose is never replaced; a failure is
// silent and asked again on a later visit).

import { useActionState, useEffect, useRef } from "react";

import {
  INITIAL_PREFERENCE_STATE,
  type PreferenceActionState,
} from "../application/preferences.ts";
import { FormSubmit } from "./app-link.tsx";
import { Alert } from "./design-system.tsx";

type ShownState = { readonly status: string };

// The server action a page hands over (its previous state is never read; a
// refusal of the step-up gate is one more fixed state).
type PreferenceAction = (
  previous: PreferenceActionState,
  formData: FormData,
) => Promise<ShownState>;

function usePreferenceForm(action: PreferenceAction) {
  return useActionState(
    action as (previous: ShownState, formData: FormData) => Promise<ShownState>,
    INITIAL_PREFERENCE_STATE as ShownState,
  );
}

function preferenceMessage(state: { readonly status: string }): {
  readonly tone: "success" | "error";
  readonly text: string;
} | null {
  switch (state.status) {
    case "saved":
    case "unchanged":
      return { tone: "success", text: "Saved." };
    case "idle":
      return null;
    case "invalid":
      return {
        tone: "error",
        text: "That choice couldn’t be saved. Please choose again.",
      };
    case "denied":
      return {
        tone: "error",
        text: "This account can’t change this setting.",
      };
    default:
      return {
        tone: "error",
        text: "Your change couldn’t be saved right now. Please try again.",
      };
  }
}

function Message({ state }: { readonly state: { readonly status: string } }) {
  const message = preferenceMessage(state);
  if (message === null || message.tone === "success") {
    return null;
  }
  return (
    <Alert tone="error" title="Not saved" role="alert">
      {message.text}
    </Alert>
  );
}

export function PreferenceSwitch({
  action,
  enabled,
  title,
  description,
  rowClass,
  titleClass,
  descriptionClass,
}: {
  readonly action: PreferenceAction;
  readonly enabled: boolean;
  readonly title: string;
  readonly description: string;
  readonly rowClass: string;
  readonly titleClass: string;
  readonly descriptionClass: string;
}) {
  const [state, formAction] = usePreferenceForm(action);
  return (
    <form action={formAction}>
      <div className={rowClass}>
        <div>
          <p className={titleClass}>{title}</p>
          <p className={descriptionClass}>{description}</p>
        </div>
        <input type="hidden" name="enabled" value={enabled ? "off" : "on"} />
        <FormSubmit
          className={enabled ? "switch on" : "switch"}
          role="switch"
          aria-checked={enabled ? "true" : "false"}
          aria-label={title}
        />
      </div>
      <Message state={state} />
    </form>
  );
}

export function ZoneChooser({
  action,
  current,
  zones,
}: {
  readonly action: PreferenceAction;
  // The client's recorded zone, or null (the browser's zone is shown).
  readonly current: string | null;
  readonly zones: readonly string[];
}) {
  const [state, formAction] = usePreferenceForm(action);
  const done = state.status === "saved" || state.status === "unchanged";
  return (
    <form action={formAction} className="rz-zone-pick">
      <label className="sm">
        <span className="muted">Show times in</span>{" "}
        <select
          // Keyed on the saved zone: React resets an uncontrolled form to its
          // first defaults after the action, so without a new key the select
          // showed the old zone until a reload.
          key={current ?? ""}
          name="timezone"
          defaultValue={current ?? undefined}
          aria-label="Time zone"
        >
          {current === null ? (
            <option value="">Choose a time zone</option>
          ) : null}
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone.replaceAll("_", " ")}
            </option>
          ))}
        </select>
      </label>{" "}
      <FormSubmit className="btn btn-sm btn-quiet" pendingLabel="Saving…">
        Save
      </FormSubmit>
      {done ? (
        <span className="xs muted" role="status">
          {" "}
          Saved.
        </span>
      ) : null}
      <Message state={state} />
    </form>
  );
}

export function BrowserZoneDefault({
  save,
}: {
  readonly save: (formData: FormData) => Promise<unknown>;
}) {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) {
      return;
    }
    sent.current = true;
    let zone = "";
    try {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    } catch {
      return;
    }
    if (zone === "") {
      return;
    }
    const form = new FormData();
    form.set("timezone", zone);
    form.set("automatic", "on");
    save(form).catch(() => undefined);
  }, [save]);
  return null;
}
