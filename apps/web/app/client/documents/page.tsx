// The client's documents across their Consultations (DEV-001 pass 9; PASS3
// REC-5; MBS sections 15 and 18.2 "documents").
//
// Rendered on the server for every request and never indexed. The verified
// client of the request decides access (the client intake sources); the
// database answers the current document versions the client may see across
// their own Consultations, by the same rule as each Consultation's document
// list (uploaded by the client, or shared with the client): the declared
// type, size and version, when it was added and by whom, and its sharing
// state, newest first (client_documents). No storage path, link or content
// is shown here, and nothing changes: each document links to its
// Consultation page, where opening, downloading and sharing are decided
// again. No new document capability is added. The database records no file
// name, so a document is named by its type, size and version. Inside the
// client account beside My consultations (which links here), with the
// account's existing table markup; the attorney's presentable name per
// Consultation comes from the client's own parties read
// (client_consultation_parties), and without it the documents are shown as
// before.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolveClientConsultationParties } from "../../../src/application/consultation-outcomes.ts";
import { clientConsultationPathFor } from "../../../src/application/consultations.ts";
import { resolveClientDocuments } from "../../../src/application/participant-workspaces.ts";
import { getShellView } from "../../../src/application/shell.ts";
import { CLIENT_OUTCOME_SOURCES } from "../../../src/infrastructure/consultations/completion-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../src/infrastructure/identity/server-session-source.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import { CLIENT_WORKSPACE_SOURCES } from "../../../src/infrastructure/workspaces/workspace-adapter.ts";
import {
  ClientAccount,
  ClientGate,
} from "../../../src/presentation/client-account.tsx";
import {
  Alert,
  AppLink,
  ButtonLink,
  Status,
  Table,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { SitePage } from "../../../src/presentation/site-chrome.tsx";
import {
  byteSizeText,
  DOCUMENT_TYPE_LABELS,
  DOCUMENTS_INTRO,
  MORE_DOCUMENTS_NOTE,
  NO_CLIENT_DOCUMENTS,
  sharingLabel,
  TIMES_NOTE,
  uploaderLabel,
} from "../../../src/presentation/workspace-labels.ts";
import { signOut } from "../../sign-in/actions.ts";
import { LocalTime } from "../../../src/presentation/local-time.tsx";

export const metadata: Metadata = {
  title: "Your documents",
  robots: { index: false, follow: false },
};

export default async function ClientDocumentsPage() {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const view = await resolveClientDocuments(CLIENT_WORKSPACE_SOURCES);
  if (view.status === "sign-in-required") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Sign in to continue">
          <p className="sm muted">
            Your documents are available only to their signed-in client.
          </p>
          <AppLink
            className="btn btn-ink"
            href="/sign-in?continuation=%2Fclient%2Fdocuments"
          >
            Sign in
          </AppLink>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status === "denied") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Your documents">
          <Alert tone="warning" title="Not available" role="status">
            This account does not have client documents.
          </Alert>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "client_document_list.unavailable", {
      route: "/client/documents",
      outcome: view.status,
    });
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Your documents">
          <Alert tone="error" title="Something went wrong" role="alert">
            Your documents could not be shown right now. Please try again later.
          </Alert>
        </ClientGate>
      </SitePage>
    );
  }
  // The attorney's presentable name per Consultation, from the client's own
  // parties read; without it the documents are shown as before.
  const parties = await resolveClientConsultationParties(
    CLIENT_OUTCOME_SOURCES,
  );
  const nameOf = (consultationId: string) =>
    parties.status === "ready"
      ? (parties.parties.get(consultationId)?.attorneyName ?? null)
      : null;
  return (
    <SitePage session={shell.session} signOut={signOut}>
      <ClientAccount area="consultations" heading="Your documents">
        <AppLink className="link sm" href="/client/consultations">
          ← My consultations
        </AppLink>
        <section
          className="cx-card cx-pad rz-cx-panel l-mt12"
          aria-label="Your documents"
        >
          <Text tone="muted">{DOCUMENTS_INTRO}</Text>
          <Text tone="muted">{TIMES_NOTE}</Text>
          {view.documents.length === 0 ? (
            <Text>{NO_CLIENT_DOCUMENTS}</Text>
          ) : (
            <Table id="client-documents" caption="Your documents">
              <thead>
                <tr>
                  <th scope="col">Document</th>
                  <th scope="col">Added</th>
                  <th scope="col">Sharing</th>
                  <th scope="col">Consultation</th>
                </tr>
              </thead>
              <tbody>
                {view.documents.map((document) => (
                  <tr key={document.documentId}>
                    <th scope="row">
                      {`${DOCUMENT_TYPE_LABELS[document.mimeType]}, ${byteSizeText(document.byteSize)}, ${document.versionLabel}`}
                    </th>
                    <td>
                      <LocalTime at={document.createdAt} style="day-time" />
                      {` · ${uploaderLabel(document.uploadedBy, document.mine)}`}
                    </td>
                    <td>
                      <Status
                        tone={
                          document.sharing === "active" ? "success" : "neutral"
                        }
                      >
                        {sharingLabel(document.sharing, document.mine)}
                      </Status>
                    </td>
                    <td>
                      {nameOf(document.consultationId) === null ? null : (
                        <span className="l-dblock">
                          {nameOf(document.consultationId)}
                        </span>
                      )}
                      <ButtonLink
                        variant="tertiary"
                        href={`${clientConsultationPathFor(document.consultationId)}#client-documents-title`}
                      >
                        Open the consultation
                      </ButtonLink>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          {view.more ? <Text tone="muted">{MORE_DOCUMENTS_NOTE}</Text> : null}
        </section>
      </ClientAccount>
    </SitePage>
  );
}
