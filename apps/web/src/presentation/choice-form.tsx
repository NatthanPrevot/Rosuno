"use client";

// A GET form whose choice applies as soon as it is made (DEV-001; the owner's
// UI/UX design's booking panel: choosing an option or a time updates the
// summary at once). Choosing a radio submits the form, which loads the same
// server page with the choice in its query; the page checks every value
// again. The form's own button stays for a browser without script. Nothing
// is stored or decided here. DEV-001 release 6 (pass 17a): the page is
// opened by the App Router (AppForm), so the rest of the page, a message
// already typed included, stays as it is and the scroll position is kept.

import type { ChangeEvent, ReactNode } from "react";

import { AppForm } from "./app-link.tsx";

export function ChoiceForm({
  action,
  children,
}: {
  // The page the choice loads (a fixed first-party path).
  readonly action: string;
  readonly children: ReactNode;
}) {
  const choose = (event: ChangeEvent<HTMLFormElement>) => {
    const target = event.target as unknown as HTMLInputElement;
    if (target.type === "radio") {
      event.currentTarget.requestSubmit();
    }
  };
  return (
    <AppForm action={action} onChange={choose}>
      {children}
    </AppForm>
  );
}
