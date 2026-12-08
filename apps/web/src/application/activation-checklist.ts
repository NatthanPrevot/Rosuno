// The attorney's account-preparation checklist and marketplace activation
// state (DEV-001 release 6, pass 18a; the owner's directive of 2026-12-01 on
// the applicant workspace and decision register row 38, Go live; the adopted
// amendment of DEC-20261201-MFA-ACTIVATION: two-step sign-in after
// submission and before activation).
//
// Pure and provider-neutral: the page hands in what its own reads already
// answered and gets back one model the applicant workspace and the approved
// attorney's Overview draw the same way:
// - the state the workspace communicates (application in progress, under
//   review, additional information required, approved with preparation
//   left, preparation complete while the review continues, ready to go
//   live, live, or paused);
// - the items grouped by who acts: From you (attorney-controlled, each with
//   its direct link, completed automatically from the reads), Waiting on
//   Rosuno (review, licence and insurance checks, practice-area and photo
//   review: never an attorney task), Done, and Not applicable;
// - public listing eligibility and booking readiness, each on its own line;
// - whether Go live (and Pause) may be offered: only as the database's own
//   readiness read answered it (attorney_marketplace_activation), which the
//   command decides again.
//
// Nothing here decides anything the database decides, and no requirement is
// invented: a headline, a biography and a photo are recommended, never
// required to go live (the database does not require them); fees, weekly
// hours, two-step sign-in and a presentable name are the database's own
// requirements.

import type { MarketplaceActivation } from "./marketplace-activation.ts";

export type ChecklistStage =
  "draft" | "information-required" | "under-review" | "approved";

export type ChecklistState =
  | "draft"
  | "information-required"
  | "under-review"
  | "prepared-awaiting-review"
  | "approved-preparing"
  | "ready-to-go-live"
  | "live"
  | "paused";

export type ItemGroup = "you" | "rosuno" | "done" | "na";

export type ChecklistItem = {
  readonly key: string;
  readonly group: ItemGroup;
  readonly title: string;
  readonly detail: string;
  readonly href: string | null;
  readonly action: string | null;
  // Needed to go live (the database's own requirement), or recommended.
  readonly required: boolean;
};

// One item of a request for more information, with the section (and
// field) it concerns.
export type InformationItem = {
  readonly text: string;
  readonly href: string;
  readonly label: string;
};

export type VerificationFacts = {
  // Each licence or insurance check Rosuno still has to make, in words.
  readonly waiting: readonly {
    readonly key: string;
    readonly title: string;
    readonly detail: string;
  }[];
  // What the attorney can fix (a record that doesn't match, an expired
  // licence, a missing licence), each with its link.
  readonly yours: readonly {
    readonly key: string;
    readonly title: string;
    readonly detail: string;
    readonly href: string;
    readonly action: string;
  }[];
  // Whether insurance is required anywhere the attorney is licensed.
  readonly insuranceRequired: boolean;
  // The licence check is met in at least one jurisdiction.
  readonly licenceVerified: boolean;
};

export type ChecklistFacts = {
  readonly stage: ChecklistStage;
  readonly informationItems: readonly InformationItem[];
  // The application's own sections (before approval) or the Public profile
  // (after), for the profile items.
  readonly profileHref: string;
  readonly photoHref: string;
  readonly profile: {
    readonly name: boolean;
    readonly headline: boolean;
    readonly bio: boolean;
  } | null;
  readonly photo:
    "none" | "pending" | "published" | "rejected" | "not-offered" | null;
  // null: the read could not be made.
  readonly fees: "set" | "not-set" | "locked" | null;
  readonly hours: boolean | null;
  // DEV-001 release 6 staging fixes (final retest; P4 4.8): the response
  // hours where Rosuno's response-hours model applies: confirmed (and
  // receiving scheduled requests), not confirmed, not applicable anywhere
  // the attorney is listed, or null when they can't be read. Left out (the
  // applicant workspace), nothing is said about them.
  readonly responseHours?:
    "confirmed" | "unconfirmed" | "not-applicable" | null;
  readonly twoStep: "on" | "off" | "unknown";
  // Before submission: practice-area drafts still missing what configured
  // requirements ask for.
  readonly configuredPending: number;
  readonly verification: VerificationFacts | null;
  readonly practiceAreas: {
    readonly pending: number;
    readonly approved: number;
    // Approved areas Rosuno no longer offers in its catalog (hosted E2E
    // r119 D2): never shown in the practice-area filter.
    readonly retired: readonly string[];
  } | null;
  readonly activation: MarketplaceActivation | null;
  readonly jurisdictionName: (id: string) => string;
};

export type Checklist = {
  readonly state: ChecklistState;
  readonly items: readonly ChecklistItem[];
  readonly listing: { readonly ok: boolean; readonly text: string };
  readonly booking: { readonly ok: boolean; readonly text: string };
  readonly canGoLive: boolean;
  readonly canPause: boolean;
  readonly progress: { readonly done: number; readonly total: number };
};

export const TWO_STEP_HREF = "/account/security?to=%2Fattorney%2Fapplication";
// Where the attorney confirms the response hours (the schedule's Response
// hours section).
export const RESPONSE_HOURS_HREF = "/attorney/schedule?section=response";

const names = (list: readonly string[]) =>
  list.length <= 1
    ? (list[0] ?? "")
    : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;

function item(
  key: string,
  group: ItemGroup,
  title: string,
  detail: string,
  link: readonly [string, string] | null = null,
  required = true,
): ChecklistItem {
  return Object.freeze({
    key,
    group,
    title,
    detail,
    href: link?.[0] ?? null,
    action: link?.[1] ?? null,
    required,
  });
}

export function checklistOf(facts: ChecklistFacts): Checklist {
  const items: ChecklistItem[] = [];
  const approved = facts.stage === "approved";
  const submitted = facts.stage !== "draft";
  const activation =
    facts.activation !== null && facts.activation.status === "ready"
      ? facts.activation
      : null;

  // --- Requests for more information (From you, first).
  if (facts.stage === "information-required") {
    facts.informationItems.forEach((ask, index) => {
      items.push(
        item(
          `ask-${index}`,
          "you",
          ask.text,
          "Requested by Rosuno's review team.",
          [ask.href, ask.label],
        ),
      );
    });
  }
  if (facts.stage === "draft") {
    items.push(
      item(
        "application",
        "you",
        "Finish and submit your application",
        "Nothing is sent to Rosuno until you submit.",
        ["/attorney/professional", "Continue application"],
      ),
    );
  }
  if (!submitted && facts.configuredPending > 0) {
    items.push(
      item(
        "configured",
        "you",
        "Finish what Rosuno asks for your practice areas",
        `${facts.configuredPending} ${facts.configuredPending === 1 ? "practice area needs" : "practice areas need"} details.`,
        [
          "/attorney/professional?section=practice-areas",
          "Open practice areas",
        ],
      ),
    );
  }

  // --- Public profile.
  const profile = facts.profile;
  if (profile === null) {
    items.push(
      item(
        "profile",
        "you",
        "Your public profile",
        "Can't be checked right now.",
        [facts.profileHref, "Open"],
      ),
    );
  } else {
    items.push(
      profile.name && (activation === null || activation.namePresentable)
        ? item(
            "profile",
            "done",
            "Public name",
            "Shown to clients once you're live.",
            [facts.profileHref, "Edit"],
          )
        : item(
            "profile",
            "you",
            "Complete your public profile",
            activation !== null && profile.name
              ? "Your public name can't be shown as written: use the name you practise under."
              : "Add the name clients will see.",
            [facts.profileHref, "Edit profile"],
          ),
    );
    items.push(
      profile.headline && profile.bio
        ? item(
            "about",
            "done",
            "Headline and biography",
            "Added.",
            [facts.profileHref, "Edit"],
            false,
          )
        : item(
            "about",
            "you",
            "Add a headline and biography",
            "Recommended: clients read them before booking.",
            [
              facts.profileHref,
              profile.headline || profile.bio ? "Finish" : "Add",
            ],
            false,
          ),
    );
  }
  switch (facts.photo) {
    case "published":
      items.push(
        item(
          "photo",
          "done",
          "Profile photo",
          "Approved by Rosuno.",
          [facts.photoHref, "Change"],
          false,
        ),
      );
      break;
    case "pending":
      items.push(
        item(
          "photo",
          "done",
          "Profile photo",
          "Uploaded.",
          [facts.photoHref, "Change"],
          false,
        ),
      );
      items.push(
        item(
          "photo-review",
          "rosuno",
          "Photo review",
          "Rosuno's review team checks each photo before clients see it. Nothing to do unless they ask.",
          null,
          false,
        ),
      );
      break;
    case "rejected":
      items.push(
        item(
          "photo",
          "you",
          "Upload another profile photo",
          "Rosuno didn't approve the last one. Recommended.",
          [facts.photoHref, "Upload"],
          false,
        ),
      );
      break;
    case "none":
      items.push(
        item(
          "photo",
          "you",
          "Upload a profile photo",
          "Recommended: shown on your card and profile once approved.",
          [facts.photoHref, "Upload"],
          false,
        ),
      );
      break;
    case "not-offered":
      items.push(
        item(
          "photo",
          "na",
          "Profile photo",
          "Rosuno doesn't offer profile photos yet: your profile shows your initials.",
          null,
          false,
        ),
      );
      break;
    default:
      items.push(
        item(
          "photo",
          "you",
          "Profile photo",
          "Can't be checked right now.",
          [facts.photoHref, "Open"],
          false,
        ),
      );
  }

  // --- Booking readiness: fees and weekly hours.
  if (facts.fees === "set") {
    items.push(
      item("fees", "done", "Consultation fees", "Set.", [
        "/attorney/offers",
        "Review",
      ]),
    );
  } else if (facts.fees === "locked") {
    items.push(
      item(
        "fees",
        "rosuno",
        "Consultation fees",
        "Rosuno opens fees at a later stage of your application.",
        null,
      ),
    );
  } else {
    items.push(
      item(
        "fees",
        "you",
        "Set your consultation fees",
        facts.fees === null
          ? "Can't be checked right now."
          : "Needed before clients can book you.",
        ["/attorney/offers", "Set fees"],
      ),
    );
  }
  items.push(
    facts.hours === true
      ? item("hours", "done", "Weekly availability", "Set.", [
          "/attorney/schedule",
          "Review",
        ])
      : item(
          "hours",
          "you",
          "Configure your weekly availability",
          facts.hours === null
            ? "Can't be checked right now."
            : "Needed before clients can book you.",
          ["/attorney/schedule", "Add hours"],
        ),
  );

  // --- Response hours (P4 4.8): with none confirmed, no scheduled request
  // reaches the attorney, so clients can't book a time. Not a go-live
  // requirement of the database (never marked required). Left out, nothing
  // is said; null (unreadable) is never taken as confirmed.
  const responseHours =
    facts.responseHours === undefined ? "not-applicable" : facts.responseHours;
  if (responseHours === "confirmed") {
    items.push(
      item(
        "response-hours",
        "done",
        "Response hours",
        "Confirmed · you’re receiving scheduled requests.",
        [RESPONSE_HOURS_HREF, "Review"],
        false,
      ),
    );
  } else if (responseHours !== "not-applicable") {
    items.push(
      item(
        "response-hours",
        "you",
        "Confirm your response hours",
        responseHours === null
          ? "Can't be checked right now."
          : "Confirm your response hours to start receiving scheduled requests.",
        [RESPONSE_HOURS_HREF, "Review and confirm"],
        false,
      ),
    );
  }

  // --- Two-step sign-in (DEC-20261201-MFA-ACTIVATION).
  const twoStepOn =
    facts.twoStep === "on" ||
    (activation !== null && activation.twoStepEnrolled);
  items.push(
    twoStepOn
      ? item("two-step", "done", "Two-step sign-in", "On.", null)
      : item(
          "two-step",
          "you",
          "Turn on two-step sign-in",
          "Required before you go live.",
          [TWO_STEP_HREF, "Set up"],
        ),
  );

  // --- What Rosuno does (never an attorney task).
  if (facts.stage === "under-review") {
    items.push(
      item(
        "review",
        "rosuno",
        "Application review",
        "Rosuno's review team is reviewing your application.",
        null,
      ),
    );
  } else if (facts.stage === "information-required") {
    items.push(
      item(
        "review",
        "rosuno",
        "Application review",
        "Continues once you resubmit.",
        null,
      ),
    );
  } else if (approved) {
    items.push(
      item(
        "review",
        "done",
        "Application approved",
        "Approved by Rosuno.",
        null,
      ),
    );
  }
  const verification = facts.verification;
  if (verification !== null && submitted) {
    for (const entry of verification.yours) {
      items.push(
        item(entry.key, "you", entry.title, entry.detail, [
          entry.href,
          entry.action,
        ]),
      );
    }
    for (const entry of verification.waiting) {
      items.push(item(entry.key, "rosuno", entry.title, entry.detail, null));
    }
    if (verification.licenceVerified) {
      items.push(
        item(
          "licence-verified",
          "done",
          "Licence verified",
          "Checked with the licensing authority.",
          null,
        ),
      );
    }
    if (!verification.insuranceRequired) {
      items.push(
        item(
          "insurance",
          "na",
          "Insurance check",
          "Not required where you're licensed.",
          null,
          false,
        ),
      );
    }
  }
  const areas = facts.practiceAreas;
  if (areas !== null && submitted) {
    if (areas.pending > 0) {
      items.push(
        item(
          "areas",
          "rosuno",
          "Practice-area review",
          `${areas.pending} ${areas.pending === 1 ? "practice area is" : "practice areas are"} being reviewed. Each is decided on its own.`,
          null,
          false,
        ),
      );
    }
    if (areas.approved > 0) {
      items.push(
        item(
          "areas-approved",
          "done",
          "Practice areas approved",
          `${areas.approved} approved. A Rosuno approval lets you offer an area on Rosuno; it isn't a licence or a certification.`,
          null,
          false,
        ),
      );
    }
    if (areas.retired.length > 0) {
      items.push(
        item(
          "areas-retired",
          "na",
          `${names(areas.retired)} ${areas.retired.length === 1 ? "is" : "are"} no longer offered`,
          "Rosuno no longer offers this practice area in its catalog, so clients can't filter by it. Your approval stays on record; there's nothing to do.",
          null,
          false,
        ),
      );
    }
  }
  items.push(
    item(
      "talk-now",
      "na",
      "Talk Now",
      approved && activation?.listingState === "live"
        ? "Optional: turn it on from the header when you can take a call now."
        : "Optional: available once you're live.",
      null,
      false,
    ),
  );

  // --- Listing eligibility and booking readiness, each on its own. Clients
  // can't book a time while the response hours are not confirmed (final
  // retest).
  const hoursConfirmed =
    responseHours === "confirmed" || responseHours === "not-applicable";
  const booking =
    facts.fees === "set" && facts.hours === true && hoursConfirmed
      ? activation?.listingState === "live" && activation.listed.length > 0
        ? {
            ok: true,
            text: "Clients can book you: fees and weekly hours are set.",
          }
        : {
            ok: true,
            text: "Fees and weekly hours are set: clients can book you once you're live.",
          }
      : {
          ok: false,
          text: `Not bookable yet: ${names(
            [
              facts.fees === "set" ? null : "set your fees",
              facts.hours === true ? null : "add weekly hours",
              hoursConfirmed ? null : "confirm your response hours",
            ].filter((part) => part !== null),
          )}.`,
        };
  const listedNames = (activation?.listed ?? []).map(facts.jurisdictionName);
  const listableNames = (activation?.listable ?? []).map(
    facts.jurisdictionName,
  );
  const listing = !approved
    ? {
        ok: false,
        text: "Not shown to clients: your application must be approved first.",
      }
    : activation === null
      ? {
          ok: false,
          text: "Whether you can be listed can't be checked right now.",
        }
      : activation.listingState === "live" && listedNames.length > 0
        ? { ok: true, text: `Listed in ${names(listedNames)}.` }
        : activation.listingState === "paused"
          ? {
              ok: false,
              text: "Listing paused: clients don't see you until you go live again.",
            }
          : listableNames.length > 0
            ? {
                ok: true,
                text: `Eligible to be listed in ${names(listableNames)} once you go live.`,
              }
            : {
                ok: false,
                text:
                  activation.listingState === "live"
                    ? "Live, but not listed anywhere right now: see what Rosuno is checking."
                    : "Not eligible to be listed yet: see what Rosuno is checking.",
              };

  const fromYou = items.filter((entry) => entry.group === "you");
  const requiredFromYou = fromYou.filter((entry) => entry.required);
  const canGoLive =
    approved &&
    activation !== null &&
    activation.ready &&
    activation.listingState !== "live";
  const canPause = approved && activation?.listingState === "live";
  const state: ChecklistState =
    facts.stage === "draft"
      ? "draft"
      : facts.stage === "information-required"
        ? "information-required"
        : facts.stage === "under-review"
          ? requiredFromYou.length === 0
            ? "prepared-awaiting-review"
            : "under-review"
          : activation?.listingState === "live"
            ? "live"
            : canGoLive
              ? activation?.listingState === "paused"
                ? "paused"
                : "ready-to-go-live"
              : activation?.listingState === "paused"
                ? "paused"
                : "approved-preparing";
  const counted = items.filter((entry) => entry.group !== "na");
  return Object.freeze({
    state,
    items: Object.freeze(items),
    listing: Object.freeze(listing),
    booking: Object.freeze(booking),
    canGoLive,
    canPause,
    progress: Object.freeze({
      done: counted.filter((entry) => entry.group === "done").length,
      total: counted.length,
    }),
  });
}

// The words of each state, for the workspace's head.
export const STATE_TEXT: Readonly<
  Record<ChecklistState, { readonly title: string; readonly body: string }>
> = Object.freeze({
  draft: {
    title: "Application in progress",
    body: "Finish the sections of your application and submit it. You can prepare your account at the same time.",
  },
  "information-required": {
    title: "Additional information required",
    body: "Rosuno's review team asked for the items below. Update them, then resubmit your application.",
  },
  "under-review": {
    title: "Application under review",
    body: "While Rosuno reviews your application, prepare your account so you can go live as soon as you're approved.",
  },
  "prepared-awaiting-review": {
    title: "Account ready: awaiting application review",
    body: "You've done everything on your side. Rosuno's review team is reviewing your application.",
  },
  "approved-preparing": {
    title: "Application approved",
    body: "Finish the tasks below. You go live yourself once every requirement is met.",
  },
  "ready-to-go-live": {
    title: "Ready to go live",
    body: "Every requirement is met. Go live when you want clients to find and book you.",
  },
  live: {
    title: "Your profile is live",
    body: "Clients can find you wherever you're listed. You can pause your listing at any time.",
  },
  paused: {
    title: "Listing paused",
    body: "Clients don't see you while your listing is paused. Go live again whenever you're ready.",
  },
});
