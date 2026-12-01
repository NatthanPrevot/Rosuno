// The public pages' layout (DEV-001 release 6, pass 17b2; the owner's
// directive: workspace shells stay in place between views).
//
// Rendered on the server for every request: the public site frame (the
// header with the session the trusted session source answers, and the
// footer) around the public pages of this route group (Home, Find an
// attorney, the attorney profile, How it works, For attorneys, About, Help,
// Contact, Privacy, Terms and Disclosures), so it stays mounted while the
// visitor moves between them with the App Router and each page draws only
// its own sections (SitePage inside the shell). The group adds nothing to
// any address: every public URL is unchanged. This is presentation only: the
// layout decides nothing and reads no route parameter, query, header or
// cookie of its own; every page keeps its own reads and decisions on the
// server, and a page's not-found or error boundary draws its own frame, the
// shell's header and footer hidden around it by the stylesheet.

import { connection } from "next/server";
import type { ReactNode } from "react";

import { getShellView } from "../../src/application/shell.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../src/infrastructure/identity/server-session-source.ts";
import { PublicShell } from "../../src/presentation/site-chrome.tsx";
import { signOut } from "../sign-in/actions.ts";
import { siteSessionFor } from "../site-session.ts";

export default async function PublicLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  // The header follows each request's own session; never prerender it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  // DEV-001 pass 15c: a staff member's header offers the staff workspace.
  const session = await siteSessionFor(shell);
  return (
    <PublicShell session={session} signOut={signOut}>
      {children}
    </PublicShell>
  );
}
