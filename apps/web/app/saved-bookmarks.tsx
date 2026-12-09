// Who may save an attorney, and how the control is drawn (DEV-001; Saved
// attorneys). Server-side: the control follows the request's own session.
//
// A signed-in client sees the bookmark pressed or not from their own saved
// list; a visitor sees a link to sign in that returns to the same page; any
// other account (an attorney, staff) sees none, and neither does a client
// whose saved list cannot be read (nothing is drawn as saved or unsaved on a
// guess).

import type { ReactNode } from "react";

import {
  resolveSavedKeys,
  savedKeyOf,
} from "../src/application/saved-attorneys.ts";
import type { ShellView } from "../src/application/shell.ts";
import { SAVED_ATTORNEY_SOURCES } from "../src/infrastructure/workspaces/saved-attorney-adapter.ts";
import { AppLink } from "../src/presentation/app-link.tsx";
import { SaveAttorneyButton } from "./client/saved/save-button.tsx";

export type Bookmarks = (
  variant: "card" | "profile",
  attorneyId: string,
  jurisdictionId: string,
  name: string,
  path: string,
) => ReactNode;

function Glyph({ size }: { readonly size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6.5 3.5h11a1 1 0 0 1 1 1V21l-6.5-4.2L5.5 21V4.5a1 1 0 0 1 1-1z" />
    </svg>
  );
}

export async function bookmarksFor(shell: ShellView): Promise<Bookmarks> {
  if (shell.session !== "authenticated") {
    return (variant, _attorney, _jurisdiction, name, path) => {
      const href = `/sign-in?continuation=${encodeURIComponent(path)}`;
      return variant === "card" ? (
        <AppLink
          className="save"
          href={href}
          aria-label={`Sign in to save ${name}`}
        >
          <Glyph size={16} />
        </AppLink>
      ) : (
        <AppLink
          className="btn btn-line btn-sm rz-pf-save"
          href={href}
          aria-label={`Sign in to save ${name}`}
        >
          <Glyph size={13} />
          <span>Save</span>
        </AppLink>
      );
    };
  }
  const keys = await resolveSavedKeys(SAVED_ATTORNEY_SOURCES);
  // Not a client (an attorney, staff), or a saved list that cannot be read:
  // no control, and nothing drawn as saved or unsaved on a guess.
  if (keys.status !== "ready") {
    return () => null;
  }
  return (variant, attorneyId, jurisdictionId, name) => (
    <SaveAttorneyButton
      attorneyId={attorneyId}
      jurisdictionId={jurisdictionId}
      name={name}
      saved={keys.keys.has(savedKeyOf(attorneyId, jurisdictionId))}
      variant={variant}
    />
  );
}
