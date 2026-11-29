"use client";

// The design system's disclosure that stays as the visitor left it (DEV-001,
// hosted-test D5). Its first render takes the caller's open state; after
// that only the visitor opens or closes it, so a form inside it keeps its
// fixed outcome message ("Saved") in view when the page refreshes after the
// form's own change (the caller's open state may change with the data).
// Same markup and classes as Disclosure; nothing is stored or decided here.

import { useState, type ReactNode } from "react";

import { Icon } from "./design-system.tsx";

export function StickyDisclosure({
  summary,
  open = false,
  children,
}: {
  readonly summary: ReactNode;
  readonly open?: boolean;
  readonly children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(open);
  return (
    <details
      className="rz-disclosure"
      open={isOpen}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="rz-disclosure__summary">
        <span>{summary}</span>
        <Icon name="chevron" />
      </summary>
      <div className="rz-disclosure__content">{children}</div>
    </details>
  );
}
