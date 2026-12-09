// The sitemap (DEV-001; essential SEO): the public pages and every listed
// attorney's profile, for the production site only. Any other environment
// publishes nothing (robots disallows it all there), and so does a missing or
// malformed public origin. The listed profiles come from the same public
// directory reads the directory page uses and are kept for an hour.

import type { MetadataRoute } from "next";
import { connection } from "next/server";

import { resolveListedProfilePaths } from "../src/application/discovery.ts";
import { DISCOVERY_SOURCES } from "../src/infrastructure/discovery/discovery-adapter.ts";
import { readEnvironmentConfiguration } from "../src/infrastructure/environment/environment-configuration.ts";
import { configuredPublicOrigin } from "../src/infrastructure/environment/public-origin.ts";

const STATIC_PATHS = Object.freeze([
  "/",
  "/find-an-attorney",
  "/how-it-works",
  "/about",
  "/for-attorneys",
  "/help",
  "/contact",
  "/privacy",
  "/terms",
  "/disclosures",
]);

const KEEP_MS = 3_600_000;
let kept: { readonly at: number; readonly paths: readonly string[] } | null =
  null;

async function profilePaths(): Promise<readonly string[]> {
  const now = Date.now();
  if (kept !== null && now - kept.at < KEEP_MS) {
    return kept.paths;
  }
  const paths = await resolveListedProfilePaths(DISCOVERY_SOURCES);
  // An empty answer is not kept: it may be a read that failed.
  kept = paths.length === 0 ? null : { at: now, paths };
  return paths;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const origin = configuredPublicOrigin();
  if (
    origin === null ||
    readEnvironmentConfiguration().configuredClass !== "production"
  ) {
    return [];
  }
  const entries = [...STATIC_PATHS, ...(await profilePaths())];
  return entries.map((path) => ({ url: new URL(path, origin).toString() }));
}
