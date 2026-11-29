// The deployed build's commit, for Staging verification (DEV-001; Builder
// autonomy amendment AUT-1 S2 step 4), at /build-info.
//
// GET only: {"commit":"<40 hex>"} (200), from the build output file the
// Staging build writes. It answers 404 with no body when the configured
// environment class is production or unset, or when the file is missing or
// malformed (build-commit.ts). It is not a machine route, so on Staging the
// access gate answers first; it reads nothing of the request, logs nothing,
// and every answer is uncacheable.

import { readBuildCommit } from "../../src/infrastructure/environment/build-commit.ts";
import { readEnvironmentConfiguration } from "../../src/infrastructure/environment/environment-configuration.ts";

export const dynamic = "force-dynamic";

const HEADERS = Object.freeze({
  "cache-control": "no-store, max-age=0",
  "x-robots-tag": "noindex, nofollow, noarchive",
});

export async function GET(): Promise<Response> {
  const commit = await readBuildCommit(
    readEnvironmentConfiguration().configuredClass,
  );
  if (commit === null) {
    return new Response(null, { status: 404, headers: HEADERS });
  }
  return new Response(JSON.stringify({ commit }), {
    status: 200,
    headers: { ...HEADERS, "content-type": "application/json; charset=utf-8" },
  });
}
