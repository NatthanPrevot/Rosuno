// Selecting an attorney (MVP-001 S5; MBS sections 10, 18.1 and 18.6).
//
// Rendered on the server for every request. The only request values read are
// the selection's own query values (attorney, jurisdiction, practice area,
// availability, page and, DEV-001 pass 6, the card's request path), which the discovery use case checks on the server; a
// malformed or manipulated selection is not found. An anonymous visitor is
// offered sign-in, which continues to exactly this selection afterwards. A
// verified client chooses one of their own open Intakes and how soon they
// need help, and confirms; the database then decides afresh whether the
// selection can be recorded. Any other account is refused. The client
// chooses: nothing here selects or replaces an attorney.
//
// DEV-001 (journey fixes): the page reads the request's shell session, as
// the attorney profile does, so a signed-in client sees the signed-in header
// (D12). A client with no submitted legal matter is offered "Start a legal
// matter", which comes back to exactly this selection once the matter is
// submitted (the continuation is rebuilt from the checked selection, L6).
// When the card already chose Talk now or Schedule, the path is not asked
// again; after the selection is recorded the client goes straight to Review.
//
// DEV-001 pass 10 (PASS3 C-PROF-1): the profile booking panel's choice (an
// option and an optional date, the query values option and day) is checked
// with the selection (a malformed one is not found), kept through sign-in,
// and carried to Review; it is never recorded with the selection.
//
// DEV-001 release 5 (pass 16e; hosted E2E D4): a signed-out visitor goes
// straight to the sign-in page for this selection ("Sign in to send your
// request"), whose address the discovery use case built from the checked
// selection and choice (signInHref), instead of a panel asking them to sign
// in first. After sign-in, a client whose legal matter is unambiguous goes
// on to the request review (src/application/booking-continuation.ts); any
// other client comes back here and chooses as before.

import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import {
  bookingChoiceOf,
  resolveSelection,
  selectionOf,
} from "../../../src/application/discovery.ts";
import { getShellView } from "../../../src/application/shell.ts";
import { intakeContinuationQuery } from "../../../src/application/sign-in-continuation.ts";
import { DISCOVERY_SOURCES } from "../../../src/infrastructure/discovery/discovery-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../src/infrastructure/identity/server-session-source.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import {
  Alert,
  ButtonLink,
  Cluster,
  Text,
} from "../../../src/presentation/design-system.tsx";
import {
  MORE_INTAKES_NOTE,
  NO_OPEN_INTAKES,
  SELECTION_NOTE,
} from "../../../src/presentation/discovery-labels.ts";
import { PublicFrame } from "../../../src/presentation/public-site.tsx";
import { signOut } from "../../sign-in/actions.ts";
import { SelectionForm } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Select an attorney",
  robots: { index: false, follow: false },
};

type QueryValue = string | string[] | undefined;

const BACK = (
  <Cluster>
    <ButtonLink variant="tertiary" href="/find-an-attorney">
      Back to the directory
    </ButtonLink>
  </Cluster>
);

export default async function SelectAttorneyPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly attorney?: QueryValue;
    readonly jurisdiction?: QueryValue;
    readonly practice_area?: QueryValue;
    readonly availability?: QueryValue;
    readonly page?: QueryValue;
    readonly path?: QueryValue;
    readonly modality?: QueryValue;
    readonly duration?: QueryValue;
    readonly max_price?: QueryValue;
    // DEV-001 pass 10: the profile booking panel's choice.
    readonly option?: QueryValue;
    readonly day?: QueryValue;
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const view = await resolveSelection(
    DISCOVERY_SOURCES,
    selectionOf(await searchParams),
    bookingChoiceOf(await searchParams),
  );
  if (view.status === "invalid") {
    notFound();
  }
  if (view.status === "sign-in-required") {
    redirect(view.signInHref);
  }
  if (view.status === "denied") {
    return (
      <PublicFrame
        session={shell.session}
        signOut={signOut}
        title="Selection unavailable"
        titleId="select-title"
      >
        <Alert tone="error" title="Not available for this account" role="alert">
          Selecting an attorney is available to signed-in client accounts.
        </Alert>
        {BACK}
      </PublicFrame>
    );
  }
  if (view.status === "not-available") {
    return (
      <PublicFrame
        session={shell.session}
        signOut={signOut}
        title="Attorney not available"
        titleId="select-title"
      >
        <Alert
          tone="warning"
          title="This attorney cannot be selected right now"
        >
          This attorney is not currently listed for this search. Return to the
          directory and choose again.
        </Alert>
        {BACK}
      </PublicFrame>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "discovery.view_unavailable", {
      route: "/find-an-attorney/select",
      outcome: view.status,
    });
    return (
      <PublicFrame
        session={shell.session}
        signOut={signOut}
        title="Selection unavailable"
        titleId="select-title"
      >
        <Alert tone="error" title="Something went wrong" role="alert">
          This selection could not be shown right now. Please try again later.
        </Alert>
        {BACK}
      </PublicFrame>
    );
  }
  return (
    <PublicFrame
      session={shell.session}
      signOut={signOut}
      title={`Select ${view.attorneyName}`}
      titleId="select-title"
    >
      <Text tone="muted">{SELECTION_NOTE}</Text>
      {view.intakes.length === 0 ? (
        <>
          <Text>{NO_OPEN_INTAKES}</Text>
          <Text tone="muted">
            Start a short legal matter first; you come back to this attorney as
            soon as it is submitted.
          </Text>
          <Cluster>
            <ButtonLink
              variant="primary"
              href={`/client/intakes?${intakeContinuationQuery(view.selection)}`}
            >
              Start a legal matter
            </ButtonLink>
          </Cluster>
        </>
      ) : (
        <>
          {view.moreIntakes ? (
            <Text tone="muted">{MORE_INTAKES_NOTE}</Text>
          ) : null}
          <SelectionForm
            selection={view.selection}
            choice={view.choice}
            intakes={view.intakes}
          />
        </>
      )}
      <Cluster>
        <ButtonLink variant="tertiary" href={view.backHref}>
          Back to the directory
        </ButtonLink>
      </Cluster>
    </PublicFrame>
  );
}
