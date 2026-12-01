// "Help me find an attorney" for everyone (DEV-001 release 6, pass 17b;
// Guided.dc.html; Builder decision: it works for a visitor who is not signed
// in as a pre-filter of the directory that is not saved, and is saved as a
// legal matter only after sign-in, through the existing intake creation).
//
// Rendered on the server for every request. The choices are the public
// directory's own (the listed jurisdictions and the active practice areas,
// with the summaries the staff catalogue holds), read through the discovery
// use case; the three steps are client state (GuidedFinder) and end in the
// directory with the answers as its own filters. Nothing is stored here.

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  discoveryQueryOf,
  resolveAreaPresentations,
  resolveDirectory,
} from "../../../../src/application/discovery.ts";
import { getShellView } from "../../../../src/application/shell.ts";
import { DISCOVERY_SOURCES } from "../../../../src/infrastructure/discovery/discovery-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../../src/infrastructure/identity/server-session-source.ts";
import { GuidedFinder } from "../../../../src/presentation/guided-finder.tsx";
import { SitePage } from "../../../../src/presentation/site-chrome.tsx";
import { signOut } from "../../../sign-in/actions.ts";

export const metadata: Metadata = {
  title: "Help me find an attorney",
};

export default async function GuidedFinderPage() {
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const [directory, presentations] = await Promise.all([
    resolveDirectory(DISCOVERY_SOURCES, discoveryQueryOf({})),
    resolveAreaPresentations(DISCOVERY_SOURCES),
  ]);
  const ready = directory.status === "ready" ? directory : null;
  return (
    <SitePage session={shell.session} signOut={signOut}>
      <GuidedFinder
        areas={(ready?.practiceAreas ?? []).map((area) => ({
          id: area.id,
          name: area.name,
          summary: presentations.get(area.id)?.summary ?? null,
        }))}
        jurisdictions={(ready?.jurisdictions ?? []).map((option) => ({
          id: option.id,
          name: option.name,
        }))}
        signedIn={shell.session === "authenticated"}
        closeHref="/find-an-attorney"
      />
    </SitePage>
  );
}
