"use client";

// The attorney workspace's persistent shell (DEV-001 release 6, pass 17a;
// the owner's directive: workspace shells stay in place between views).
//
// Drawn by the attorney layout only for an attorney whose session is
// stepped up: the workspace frame with its sidebar (once approved: the
// brand, the Talk Now card the presence draws into, the grouped sections and
// the account links; before: the applicant's short navigation), kept mounted
// while the attorney moves between the workspace's pages, so the sidebar,
// its scroll and the Talk Now switch stay where they are. The page draws only its own column inside it (AttorneyWorkspace,
// ShellFrame). The current section is the browser path's, as the staff
// navigation does; nothing else is read.
//
// Presentation only: every page still decides its own access on the server
// (its own step-up gate and use case); a section shown here never opens a
// page the attorney does not hold, and a page that refuses draws its own
// frame (the stylesheet then hides this sidebar).

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { WorkspaceShellProvider } from "./app-link.tsx";
import {
  ApplicantSidebar,
  Sidebar,
  WorkspaceFrame,
  type AttorneySection,
} from "./attorney-workspace.tsx";

// The section of the navigation a workspace path belongs to (each page's own
// section, as it names it), or null for the workspace entry.
const SECTION_PATHS: readonly (readonly [RegExp, AttorneySection])[] =
  Object.freeze([
    [/^\/attorney\/dashboard(?:\/|$)/, "dashboard"],
    [/^\/attorney\/requests(?:\/|$)/, "requests"],
    [/^\/attorney\/schedule\/week(?:\/|$)/, "calendar"],
    [/^\/attorney\/(?:consultations|documents)(?:\/|$)/, "consultations"],
    [/^\/attorney\/messages(?:\/|$)/, "messages"],
    [/^\/attorney\/(?:schedule|offers)(?:\/|$)/, "availability"],
    [/^\/attorney\/(?:professional|practice-areas|reviews)(?:\/|$)/, "profile"],
    [/^\/attorney\/earnings(?:\/|$)/, "earnings"],
    [/^\/attorney\/compliance(?:\/|$)/, "compliance"],
    [/^\/attorney\/(?:notifications|complaints)(?:\/|$)/, "settings"],
  ]);

export function sectionOfPath(path: string | null): AttorneySection | null {
  if (path === null) {
    return null;
  }
  return SECTION_PATHS.find(([pattern]) => pattern.test(path))?.[1] ?? null;
}

// The pages that draw their own application frame (ApplicantFrame), for an
// approved attorney and for one who is not approved yet.
const OWN_FRAME_APPROVED: readonly RegExp[] = Object.freeze([
  /^\/attorney\/(?:application|apply)(?:\/|$)/,
]);
const OWN_FRAME_APPLICANT: readonly RegExp[] = Object.freeze([
  /^\/attorney\/(?:application|apply|professional)(?:\/|$)/,
]);

// The applicant navigation's link for a workspace path, as each page names
// it (the practice areas and the application's own pages; the Overview for
// the rest).
export function applicantLinkOfPath(path: string | null): string {
  if (path !== null && /^\/attorney\/practice-areas(?:\/|$)/.test(path)) {
    return "/attorney/practice-areas";
  }
  if (path !== null && /^\/attorney\/professional(?:\/|$)/.test(path)) {
    return "/attorney/professional";
  }
  return "/attorney/application";
}

export function AttorneyShell({
  stage,
  children,
}: {
  // The workspace's sidebar once approved; the applicant's before.
  readonly stage: "approved" | "applicant";
  readonly children: ReactNode;
}) {
  const path = usePathname();
  // The application's own pages draw the application frame themselves
  // (ApplicantFrame), outside the workspace frame, as before.
  if (
    path !== null &&
    (stage === "approved" ? OWN_FRAME_APPROVED : OWN_FRAME_APPLICANT).some(
      (pattern) => pattern.test(path),
    )
  ) {
    return <>{children}</>;
  }
  return (
    <WorkspaceFrame>
      {stage === "approved" ? (
        <Sidebar
          section={sectionOfPath(path)}
          talk={null}
          waiting={null}
          live
        />
      ) : (
        <ApplicantSidebar current={applicantLinkOfPath(path)} />
      )}
      <WorkspaceShellProvider
        shell={stage === "approved" ? "attorney" : "applicant"}
      >
        {children}
      </WorkspaceShellProvider>
    </WorkspaceFrame>
  );
}
