// Structured data for the public pages (DEV-001; schema.org JSON-LD).
//
// Factual only: what the page itself shows, with nothing added. The platform
// (name and address), the site, and an attorney's public profile (public
// name, the practice areas and headline the profile shows, and a link). No
// rating, review, price, claim of quality, specialization or guarantee is
// ever marked up: whether any of that may be described to search engines is
// a question for counsel and the attorney-advertising rules, and nothing
// here decides it. Structured data is emitted only on a production
// deployment with a configured public origin (staging and development pages
// are not indexed); anywhere else these builders answer null.

export type StructuredDataContext = {
  // The trusted public origin, or null when none is configured.
  readonly origin: URL | null;
  // Whether this is the production deployment.
  readonly production: boolean;
};

export type JsonLd = Readonly<Record<string, unknown>>;

const CONTEXT = "https://schema.org";
const PLATFORM_NAME = "Rosuno";

function absolute(context: StructuredDataContext, path: string): string | null {
  if (!context.production || context.origin === null) {
    return null;
  }
  return new URL(path, context.origin).toString();
}

export function websiteData(context: StructuredDataContext): JsonLd | null {
  const home = absolute(context, "/");
  if (home === null) {
    return null;
  }
  return Object.freeze({
    "@context": CONTEXT,
    "@graph": Object.freeze([
      Object.freeze({
        "@type": "Organization",
        "@id": `${home}#organization`,
        name: PLATFORM_NAME,
        url: home,
      }),
      Object.freeze({
        "@type": "WebSite",
        "@id": `${home}#website`,
        name: PLATFORM_NAME,
        url: home,
        publisher: Object.freeze({ "@id": `${home}#organization` }),
      }),
    ]),
  });
}

export type ProfileFacts = {
  readonly displayName: string;
  readonly practiceAreas: readonly string[];
  readonly headline: string | null;
  // The profile's own path (with the jurisdiction when one is chosen).
  readonly path: string;
};

export function attorneyProfileData(
  context: StructuredDataContext,
  facts: ProfileFacts,
): JsonLd | null {
  const url = absolute(context, facts.path);
  const home = absolute(context, "/");
  const directory = absolute(context, "/find-an-attorney");
  if (url === null || home === null || directory === null) {
    return null;
  }
  const areas = facts.practiceAreas.filter((area) => area !== "").slice(0, 20);
  return Object.freeze({
    "@context": CONTEXT,
    "@graph": Object.freeze([
      Object.freeze({
        "@type": "ProfilePage",
        "@id": `${url}#profile`,
        url,
        isPartOf: Object.freeze({ "@id": `${home}#website` }),
        mainEntity: Object.freeze({ "@id": `${url}#attorney` }),
      }),
      Object.freeze({
        "@type": "Person",
        "@id": `${url}#attorney`,
        name: facts.displayName,
        jobTitle: "Attorney",
        url,
        ...(facts.headline === null ? {} : { description: facts.headline }),
        ...(areas.length === 0 ? {} : { knowsAbout: Object.freeze(areas) }),
      }),
      Object.freeze({
        "@type": "BreadcrumbList",
        itemListElement: Object.freeze([
          Object.freeze({
            "@type": "ListItem",
            position: 1,
            name: "Home",
            item: home,
          }),
          Object.freeze({
            "@type": "ListItem",
            position: 2,
            name: "Find an attorney",
            item: directory,
          }),
          Object.freeze({
            "@type": "ListItem",
            position: 3,
            name: facts.displayName,
            item: url,
          }),
        ]),
      }),
    ]),
  });
}

// The JSON text of a block, safe inside a script element: no sequence that
// could end the element or open a comment can appear in it.
export function jsonLdText(data: JsonLd): string {
  return JSON.stringify(data)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll(" ", "\\u2028")
    .replaceAll(" ", "\\u2029");
}
