"use client";

// The guided application's "Continue" with an unsaved-changes guard (DEV-001
// release 4, pass 15c; the owner's directive: progress is never lost by
// moving on).
//
// Each step of the application holds its own forms, each saved by its own
// button through its existing server action. Moving to the next step is a
// plain first-party link; before it is followed, this guard looks at the
// step's own forms in the page: a form whose fields differ from what the
// page rendered, or that says it holds unsaved changes itself (a controlled
// editor marks its form data-unsaved), keeps the visitor on the step and
// says so, with the way to continue anyway. Nothing is read from or sent to
// the server, nothing is stored, and the link only ever goes where the page
// said.

import { useState, type MouseEvent } from "react";

import { AppLink } from "./app-link.tsx";
import { Alert, ButtonLink } from "./design-system.tsx";

// Whether one form holds changes that are not saved: its own data-unsaved
// mark, or a field whose value differs from the value the page rendered.
export function formHasUnsavedChanges(form: HTMLFormElement): boolean {
  if (form.dataset.unsaved === "true") {
    return true;
  }
  for (const element of Array.from(form.elements)) {
    if (element instanceof HTMLInputElement) {
      if (
        element.type === "hidden" ||
        element.type === "submit" ||
        element.type === "button" ||
        element.type === "search" ||
        element.disabled
      ) {
        continue;
      }
      if (element.type === "checkbox" || element.type === "radio") {
        if (element.checked !== element.defaultChecked) {
          return true;
        }
      } else if (element.type === "file") {
        if ((element.files?.length ?? 0) > 0) {
          return true;
        }
      } else if (element.value !== element.defaultValue) {
        return true;
      }
    } else if (element instanceof HTMLTextAreaElement) {
      if (!element.disabled && element.value !== element.defaultValue) {
        return true;
      }
    } else if (element instanceof HTMLSelectElement) {
      if (element.disabled || element.options.length === 0) {
        continue;
      }
      const rendered =
        Array.from(element.options).find((option) => option.defaultSelected) ??
        element.options[0];
      if (element.value !== rendered.value) {
        return true;
      }
    }
  }
  return false;
}

export function GuardedContinue({
  href,
  label,
  done,
}: {
  // The next step's own address (a fixed first-party path).
  readonly href: string;
  readonly label: string;
  // Whether the current step is complete (the primary button), or not yet.
  readonly done: boolean;
}) {
  const [warned, setWarned] = useState(false);
  const check = (event: MouseEvent<HTMLAnchorElement>) => {
    const step = event.currentTarget.closest("section");
    const forms =
      step === null ? [] : Array.from(step.querySelectorAll("form"));
    if (forms.some(formHasUnsavedChanges)) {
      event.preventDefault();
      setWarned(true);
    }
  };
  return (
    <span className="col rz-ap-continue">
      {warned ? (
        <Alert tone="warning" title="Changes not saved yet" role="alert">
          Some changes on this step aren&apos;t saved yet. Save them with their
          own button first, or continue without them.{" "}
          <AppLink className="link" href={href}>
            Continue without saving
          </AppLink>
        </Alert>
      ) : null}
      <ButtonLink
        variant={done ? "primary" : "secondary"}
        href={href}
        onClick={check}
      >
        {label}
      </ButtonLink>
    </span>
  );
}
