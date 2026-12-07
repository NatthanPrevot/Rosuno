// The attorney application's five sections (DEV-001 release 5, pass 16b;
// the owner's directive of 2026-11-30: one guided onboarding in five
// sections, autosave and resume, selectors over typing, no repeated
// information).
//
// Pure and provider-neutral: the professional setup page hands in what its
// own reads already answered (the profile details, the licence and
// insurance claims with their review state, the practice-area drafts and
// their completeness) and gets back each section's state, the section a
// visit opens and the section a query value names. Nothing here reads,
// writes or decides anything the database decides: a section marked done is
// a reading aid for the applicant, never a check the submission relies on
// (attorney_submit_application checks every application draft again, and
// review staff decide the rest).
//
// Authenticator setup is not one of the sections: it is the required gate
// before them (the attorney step-up gate), unchanged.
//
// DEV-001 release 6, pass 18a (the owner's directive of 2026-12-01): the
// sections are Personal information, Licences & credentials, Practice areas
// & specializations (what configuration asks for a chosen area is drawn
// right under it, so "Verification & documents" is gone and its query value
// opens the practice areas), About you (the profile studio: headline,
// biography and photo with the live preview; recommended, never a condition
// of submitting) and Review & submit.

export const APPLICATION_SECTIONS = Object.freeze([
  "personal",
  "credentials",
  "practice-areas",
  "about",
  "review",
] as const);
export type ApplicationSection = (typeof APPLICATION_SECTIONS)[number];

// A section's state on the progress rail: finished, still to finish, or
// needing the applicant's attention (a claim review staff flagged, a
// practice area that can't be sent with the application).
export const SECTION_STATES = Object.freeze([
  "done",
  "todo",
  "attention",
] as const);
export type SectionState = (typeof SECTION_STATES)[number];

// The one query value the application reads to open a section, and the
// page's own address for each section (fixed first-party paths only).
export const SECTION_QUERY = "section";
export const sectionHref = (section: ApplicationSection): string =>
  `/attorney/professional?${SECTION_QUERY}=${section}`;

// The steps of the earlier seven-step application, as links already sent
// (emails, bookmarks) still name them: each opens the section that now
// holds it. A fixed table; anything else names nothing.
const LEGACY_STEPS: Readonly<Record<string, ApplicationSection>> =
  Object.freeze({
    licences: "credentials",
    insurance: "credentials",
    "practice-areas": "practice-areas",
    about: "about",
    review: "review",
  });

// DEV-001 release 6 (pass 18a): section values links already sent may name
// that no longer exist, each opening the section that now holds it.
const LEGACY_SECTIONS: Readonly<Record<string, ApplicationSection>> =
  Object.freeze({
    verification: "practice-areas",
  });

// The section a query value names, read strictly: exactly one of the five
// (or, under the earlier step query, one of the fixed legacy steps), else
// null (the visit then opens the section to resume).
export function sectionOf(
  section: unknown,
  legacyStep: unknown = undefined,
): ApplicationSection | null {
  if (
    typeof section === "string" &&
    (APPLICATION_SECTIONS as readonly string[]).includes(section)
  ) {
    return section as ApplicationSection;
  }
  if (typeof section === "string" && Object.hasOwn(LEGACY_SECTIONS, section)) {
    return LEGACY_SECTIONS[section];
  }
  if (section !== undefined) {
    return null;
  }
  return typeof legacyStep === "string" &&
    Object.hasOwn(LEGACY_STEPS, legacyStep)
    ? LEGACY_STEPS[legacyStep]
    : null;
}

// What the page's reads answered, reduced to what the sections need.
export type SectionFacts = {
  // The application was sent (under review, or decided).
  readonly submitted: boolean;
  // The recorded name shown to clients (the account's name until saved).
  readonly displayName: string;
  // Licence and insurance claims on file (withdrawn claims don't count),
  // and those review staff flagged that the applicant can correct now.
  readonly licences: number;
  readonly policies: number;
  readonly flaggedClaims: number;
  // The practice areas: whether at least one is chosen (an application
  // draft, or a request or membership already on record), how many drafts
  // can't be sent with the application (a jurisdiction Rosuno hasn't opened
  // yet), and whether the practice areas could be read at all.
  readonly practiceAreasRead: boolean;
  readonly practiceAreasChosen: boolean;
  readonly unsendableDrafts: number;
  // The application drafts still missing what their configured
  // requirements ask for (answers, acknowledgments, a statement or a
  // document).
  readonly incompleteDrafts: number;
  // DEV-001 release 6 (pass 18a): the headline and biography are saved.
  readonly aboutAdded?: boolean;
};

export type SectionStates = Readonly<Record<ApplicationSection, SectionState>>;

// Each section's state. Once the application is sent every section is
// done: nothing in it can be changed until review staff return it.
export function sectionStatesOf(facts: SectionFacts): SectionStates {
  if (facts.submitted) {
    return Object.freeze({
      personal: "done",
      credentials: "done",
      "practice-areas": "done",
      about: "done",
      review: "done",
    });
  }
  const personal: SectionState =
    facts.displayName.trim() === "" ? "todo" : "done";
  const claims: SectionState =
    facts.flaggedClaims > 0
      ? "attention"
      : facts.licences > 0 && facts.policies > 0
        ? "done"
        : "todo";
  // DEV-001 release 6 (pass 18a): the practice areas are done once one is
  // chosen and no draft lacks what configuration asks for under it.
  const areas: SectionState = !facts.practiceAreasRead
    ? "todo"
    : facts.unsendableDrafts > 0
      ? "attention"
      : facts.practiceAreasChosen && facts.incompleteDrafts === 0
        ? "done"
        : "todo";
  return Object.freeze({
    personal,
    credentials: claims,
    "practice-areas": areas,
    about: facts.aboutAdded === true ? "done" : "todo",
    review: "todo",
  });
}

// The section a visit opens when no section is named: the review once the
// application is sent; otherwise the first section not done (a section
// needing attention is not done), else the review.
export function resumeSectionOf(
  states: SectionStates,
  submitted: boolean,
): ApplicationSection {
  if (submitted) {
    return "review";
  }
  return (
    APPLICATION_SECTIONS.find(
      // DEV-001 release 6 (pass 18a): About you is recommended, so a visit
      // never resumes there on its own.
      (section) =>
        section !== "review" &&
        section !== "about" &&
        states[section] !== "done",
    ) ?? "review"
  );
}

// The sections before and after one, for Back and Continue.
export function neighboursOf(section: ApplicationSection): {
  readonly previous: ApplicationSection | null;
  readonly next: ApplicationSection | null;
} {
  const index = APPLICATION_SECTIONS.indexOf(section);
  return {
    previous: index > 0 ? APPLICATION_SECTIONS[index - 1] : null,
    next:
      index < APPLICATION_SECTIONS.length - 1
        ? APPLICATION_SECTIONS[index + 1]
        : null,
  };
}
