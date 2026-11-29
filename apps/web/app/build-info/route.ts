// The deployed build's commit and source digest, for Staging verification
// (DEV-001; Builder autonomy amendment AUT-1 S2 step 4), at /build-info.
//
// GET only: {"commit":"<40 hex>"|null,"source_sha256":"<64 hex>"|null,
// "source_files":<count>} (200). The commit comes from the build output file
// the Staging build writes (null when missing or malformed); the source digest
// is computed once per process from the deployed source files
// (build-commit.ts). It answers 404 with no body when the configured
// environment class is production or unset. It is not a machine route, so on
// Staging the access gate answers first; it reads nothing of the request, logs
// nothing, and every answer is uncacheable.

import {
  readBuildCommit,
  readSourceDigest,
} from "../../src/infrastructure/environment/build-commit.ts";
import { readEnvironmentConfiguration } from "../../src/infrastructure/environment/environment-configuration.ts";

export const dynamic = "force-dynamic";

const HEADERS = Object.freeze({
  "cache-control": "no-store, max-age=0",
  "x-robots-tag": "noindex, nofollow, noarchive",
});

export async function GET(): Promise<Response> {
  const configuredClass = readEnvironmentConfiguration().configuredClass;
  const source = readSourceDigest(configuredClass);
  if (source === null) {
    return new Response(null, { status: 404, headers: HEADERS });
  }
  const commit = await readBuildCommit(configuredClass);
  const digest = await source;
  return new Response(
    JSON.stringify({
      commit,
      source_sha256: digest.sha256,
      source_files: digest.files,
    }),
    {
      status: 200,
      headers: {
        ...HEADERS,
        "content-type": "application/json; charset=utf-8",
      },
    },
  );
}
