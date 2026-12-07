// The profile studio's tabs (DEV-001 release 6, pass 18a), shared by the
// professional page (a server component, which reads the tab query value
// strictly against this list) and the studio itself (a client component).
//
// This module carries no client directive on purpose: a server module that
// imports a value from a client-directive module receives a client
// reference, never the array, so the page's STUDIO_TABS.find(...) failed on
// hosted Staging (release 6 staging fixes; tests/dev-001-client-boundary
// keeps every such import out).

export const STUDIO_TABS = Object.freeze([
  "basics",
  "practice",
  "photo",
] as const);
export type StudioTab = (typeof STUDIO_TABS)[number];
