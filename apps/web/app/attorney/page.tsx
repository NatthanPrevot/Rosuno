// Protected existing-attorney workspace entry (P3-001).
//
// Rendered on the server for every request: the trusted server session and
// the trusted attorney principal source decide access through the unchanged
// Security Shell, and the page shows only the fixed state that results.
// Direct entry and every repeated request are decided the same way. The page
// reads no route parameter, query, header, cookie, or form field of its own,
// offers no form or mutation, and redirects nowhere of its own (MVP-001 S2:
// the step-up gate first sends an attorney whose session is not stepped up
// to a fixed account page). An admitted attorney sees
// a restricted entry that keeps active User account access, the Attorney
// Profile lifecycle stage, professional verification, and current eligibility
// apart: this page establishes no verification and determines no
// eligibility, and points to the professional setup (P3-003), which shows
// claims, evidence status, and recorded determinations separately, to the
// schedule (MVP-001 S4), to the offers (MVP-001 S6, PS-A3), to the
// ledger-derived earnings (MVP-001 S7), to the request queue (MVP-001 S8)
// and to the consultations (MVP-001 S9), each of which decides its own
// access (MVP-001 S11 pass 2B: and to the dashboard, which also decides its
// own access). Refused
// and unavailable requests each see one fixed message and no profile data;
// every refusal also offers the same fixed link to the attorney application
// entry (P3-002), which decides afresh on its own.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, the attorney
// workspace): the admitted attorney sees the entry inside the workspace frame;
// every other state renders the design's signed-out panel, which shows no
// workspace navigation. DEV-001 registration and routing: the sign-in link
// returns here after signing in (the attorney layout's account strip links
// an application's status page).
//
// DEV-001 release 6 staging fixes (F8): an admitted attorney is sent on to
// the dashboard (the workspace home, which decides its own access again)
// instead of the earlier restricted entry page; every other state is shown
// here as before.

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { resolveAttorneyWorkspaceAccess } from "../../src/application/attorney-access.ts";
import { ATTORNEY_PRINCIPAL_SOURCE } from "../../src/infrastructure/identity/attorney-principal-source.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../src/infrastructure/identity/server-session-source.ts";
import { AttorneyGate } from "../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  ButtonLink,
  Cluster,
  Text,
} from "../../src/presentation/design-system.tsx";
import { requireSteppedUp } from "../account/gate.ts";

export const metadata: Metadata = {
  title: "Attorney workspace",
  robots: { index: false, follow: false },
};

// DEV-001: the owner's UI/UX design. A visitor the page does not admit sees
// the design's signed-out panel, which holds no workspace navigation.
function GateFrame({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <AttorneyGate titleId="attorney-workspace-title" title={title}>
      {children}
    </AttorneyGate>
  );
}

export default async function AttorneyWorkspacePage() {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("attorney", "/attorney");
  const access = await resolveAttorneyWorkspaceAccess({
    session: SUPABASE_SERVER_SESSION_SOURCE,
    attorney: ATTORNEY_PRINCIPAL_SOURCE,
  });
  if (access.status === "granted") {
    // DEV-001 release 6 staging fixes (F8): the admitted attorney's workspace
    // home is the dashboard, which decides its own access again.
    redirect("/attorney/dashboard");
  }
  if (access.status === "sign-in-required") {
    return (
      <GateFrame title="Sign in to continue">
        <Text tone="muted">
          The attorney workspace is available only to a signed-in account with
          existing attorney access.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href="/sign-in?continuation=%2Fattorney"
          >
            Sign in
          </ButtonLink>
          <ButtonLink variant="tertiary" href="/">
            Return to the home page
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (access.status === "denied") {
    return (
      <GateFrame title="Attorney workspace not available">
        <Alert tone="warning" title="No workspace access" role="status">
          This account does not have access to the attorney workspace. Any other
          access the account has is unchanged.
        </Alert>
        <Cluster>
          <ButtonLink variant="secondary" href="/attorney/apply">
            Attorney application
          </ButtonLink>
          <ButtonLink variant="tertiary" href="/">
            Return to the home page
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  return (
    <GateFrame title="Attorney workspace unavailable">
      <Alert tone="error" title="Access could not be confirmed" role="alert">
        The attorney workspace could not be opened right now. Please try again
        later.
      </Alert>
      <Cluster>
        <ButtonLink variant="tertiary" href="/">
          Return to the home page
        </ButtonLink>
      </Cluster>
    </GateFrame>
  );
}
