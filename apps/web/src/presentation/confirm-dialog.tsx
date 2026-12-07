"use client";

// The design's confirmation dialog (DEV-001 pass 3; the End, End early,
// Cancel and Withdraw modals: CD-I2, CD-B1): a title, a body, the
// autofocused way back ("Keep going") and the confirming submit button.
//
// It is rendered inside the form it confirms, so the confirming button
// submits that form and the server decides afresh as for any submission;
// the dialog itself decides nothing. Escape and the way back close it. No
// inline style: the scrim and the dialog are the design system's classes
// (the client's modal and the workspace's dialog).

import { useEffect, useRef, type ReactNode } from "react";
import { FormSubmit } from "./app-link.tsx";

export function ConfirmDialog({
  id,
  title,
  children,
  keepLabel,
  confirmLabel,
  onKeep,
  pending = false,
  destructive = false,
}: {
  // The title's id (the dialog is labelled by it).
  readonly id: string;
  readonly title: string;
  // The body.
  readonly children?: ReactNode;
  readonly keepLabel: string;
  readonly confirmLabel: string;
  readonly onKeep: () => void;
  readonly pending?: boolean;
  readonly destructive?: boolean;
}) {
  const keep = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    keep.current?.focus();
  }, []);
  return (
    <div className="scrim rz-dlg-scrim">
      <div
        className="modal dlg rz-dlg"
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            onKeep();
          }
        }}
      >
        <h2 className="h4 rz-dlg__title" id={id}>
          {title}
        </h2>
        {children === undefined ? null : (
          <div className="rz-dlg__body">{children}</div>
        )}
        <div className="row rz-dlg__acts">
          <button
            ref={keep}
            className="btn btn-ink"
            type="button"
            disabled={pending}
            onClick={onKeep}
          >
            {keepLabel}
          </button>
          <FormSubmit
            className={
              destructive ? "btn btn-line rz-dlg__end" : "btn btn-line"
            }
            disabled={pending}
          >
            {confirmLabel}
          </FormSubmit>
        </div>
      </div>
    </div>
  );
}
