// The crawler rules (DEV-001 pass 7; PASS6-SPEC §5, PASS3 N-P2, G3 §5.10).
//
// Read on the server for every request from the configured environment class
// (the existing environment configuration; nothing is defaulted): a
// production deployment allows crawling, exactly as having no rules file
// does, and every other deployment (development, staging, or a class that is
// missing or malformed, which no correctly bound production has) disallows
// all crawling. Nothing else is read, and no path or address is named.

import type { MetadataRoute } from "next";

import { readEnvironmentConfiguration } from "../src/infrastructure/environment/environment-configuration.ts";
import { configuredPublicOrigin } from "../src/infrastructure/environment/public-origin.ts";

export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  if (readEnvironmentConfiguration().configuredClass !== "production") {
    return { rules: { userAgent: "*", disallow: "/" } };
  }
  const origin = configuredPublicOrigin();
  return {
    rules: { userAgent: "*", allow: "/" },
    ...(origin === null
      ? {}
      : { sitemap: new URL("/sitemap.xml", origin).toString() }),
  };
}
