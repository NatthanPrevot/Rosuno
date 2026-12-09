// The profile read, made once per request (DEV-001): the page's metadata (the
// tab, history, bookmarks and link previews name the attorney) and the screen
// draw from the same read, so one visit counts once against the public read
// rate limit.

import { cache } from "react";

import { resolveAttorneyProfileForLink } from "../../../../src/application/discovery.ts";
import { DISCOVERY_SOURCES } from "../../../../src/infrastructure/discovery/discovery-adapter.ts";

export const readProfileForLink = cache(
  (attorney: string, jurisdiction: string | string[] | undefined) =>
    resolveAttorneyProfileForLink(DISCOVERY_SOURCES, attorney, jurisdiction),
);
