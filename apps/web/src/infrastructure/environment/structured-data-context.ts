// The structured data context of this deployment (DEV-001): the trusted
// public origin and whether this is the production deployment (the same
// reads the crawler rules and the sitemap use).

import type { StructuredDataContext } from "../../application/structured-data.ts";
import { readEnvironmentConfiguration } from "./environment-configuration.ts";
import { configuredPublicOrigin } from "./public-origin.ts";

export function structuredDataContext(): StructuredDataContext {
  return Object.freeze({
    origin: configuredPublicOrigin(),
    production: readEnvironmentConfiguration().configuredClass === "production",
  });
}
