// The staff frame around the sign-in security pages (DEV-001 release 4,
// pass 15c; the owner's directive: administrators never appear as clients
// while signing in).
//
// When the step-up or authenticator setup page serves a staff member (the
// page's own use case decided the principal kind from the account's own
// Staff Profile), it is drawn in the staff workspace's frame without its
// navigation, exactly as the staff layout draws a session that is not
// stepped up yet: the Admin brand, the page header and one panel holding the
// page's own content (its fixed text and the existing forms).
//
// Presentation only: it reads nothing, decides nothing and offers no link to
// any other workspace. No inline style is written.

import type { ReactNode } from "react";

import { StaffBody, StaffHeader, StaffShell } from "./staff-workspace.tsx";

export function StaffSecurityFrame({
  titleId,
  title,
  subtitle,
  children,
}: {
  readonly titleId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly children: ReactNode;
}) {
  return (
    <StaffShell navigation={null} views={null}>
      <StaffHeader titleId={titleId} title={title} subtitle={subtitle} />
      <StaffBody>
        <section
          className="w-card st-panel rz-st-secure"
          aria-labelledby={titleId}
        >
          {children}
        </section>
      </StaffBody>
    </StaffShell>
  );
}
