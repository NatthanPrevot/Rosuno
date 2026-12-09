// One setting as a single line: what it is, its value now and a Change action that opens its form in place.
// A settings page reads as a list of facts first; a form appears only for the one thing being changed.
import type { ReactNode } from "react";

export function SettingRow({
  title,
  value,
  children,
}: {
  readonly title: string;
  readonly value: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <details className="st-setting">
      <summary>
        <span className="st-setting-t">{title}</span>
        <span className="st-setting-v">{value}</span>
        <span className="st-setting-a" aria-hidden="true">
          Change
        </span>
      </summary>
      <div className="st-setting-body">{children}</div>
    </details>
  );
}
