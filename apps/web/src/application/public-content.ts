// Public content pages (MVP-001 S5; MBS sections 17 and 18.1; MVP-001 Packet
// rule 11 and the section 3 gate "Public content, Privacy, Terms,
// disclosures": unapproved content is not rendered).
//
// Pure and deterministic. The renderer fails closed: no public content,
// legal text or disclosure is approved, and this module holds none, so every
// known topic resolves only to its title and the fixed statement that its
// information is not yet available. Any other topic is not found. Approved
// content would arrive through its own approved source in a later change;
// nothing here can render text that has not been approved.
//
// DEV-001 release 6 (pass 17b2): that later change came for How it works,
// For attorneys, About and Contact (and the Help page, which never used this
// module): the owner approved the UI/UX reference's marketing copy where it
// is accurate and supported by the product (decision register row 37), and
// those pages draw it from their own fixed source (the public pages module
// of the presentation layer). The topics whose text is the counsel's to
// write stay here, fail-closed as before.

export const PUBLIC_CONTENT_TOPICS = Object.freeze({
  terms: "Terms",
  disclosures: "Disclosures",
} as const);

export type PublicContentTopic = keyof typeof PUBLIC_CONTENT_TOPICS;

export type PublicContentView =
  | {
      readonly status: "not-available";
      readonly title: string;
      readonly statement: string;
    }
  | { readonly status: "not-found" };

const NOT_FOUND = Object.freeze({ status: "not-found" } as const);

export function publicContentOf(topic: unknown): PublicContentView {
  if (
    typeof topic !== "string" ||
    !Object.hasOwn(PUBLIC_CONTENT_TOPICS, topic)
  ) {
    return NOT_FOUND;
  }
  const title = PUBLIC_CONTENT_TOPICS[topic as PublicContentTopic];
  return Object.freeze({
    status: "not-available",
    title,
    statement: `${title} information is not yet available.`,
  });
}
