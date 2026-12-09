// A client's saved attorneys (DEV-001; the design's client "Saved attorneys"
// page and the bookmark on an attorney's card and profile).
//
// Provider-neutral. A client keeps up to 50 attorneys to compare, each in the
// jurisdiction the client saw the attorney in. The record is the client's own
// and private: the database derives the caller from the request's own session
// (no identity argument), saves only an attorney listable in the jurisdiction
// now, caps the list, and audits each change. The list read answers only the
// saved attorneys that are still listed, in the directory's card shape; the
// card's other facts (offers, next opening, ratings) are the public discovery
// reads' own, per jurisdiction. Everything is read strictly as the database
// answers it; anything else is "unavailable", never invented.

import { verifiedClientOf, type ClientIntakeSources } from "./client-intake.ts";
import {
  cardDetailsOf,
  cardRatingsOf,
  isNameList,
  isText,
  isYears,
  withTalkLengths,
  type CardDetails,
  type CardRating,
  type DiscoveryReads,
  type DiscoverySources,
} from "./discovery.ts";
import {
  attempt,
  portFrom,
  rowsOf,
  type RowsResult,
} from "./professional-identity.ts";
import {
  isTimestamp,
  isUuid,
  readExact,
  readRows,
} from "./professional-records.ts";

export const MAX_SAVED_ATTORNEYS = 50;

export type SavedAttorneyPort = {
  // client_saved_attorneys()
  readonly cards: () => Promise<RowsResult>;
  // client_saved_attorney_keys()
  readonly keys: () => Promise<RowsResult>;
  // client_set_saved_attorney(...): the command's text outcome, or undefined
  // when it is unknown.
  readonly set: (
    attorneyId: string,
    jurisdictionId: string,
    saved: boolean,
  ) => Promise<unknown>;
};

export type SavedAttorneySources = {
  readonly port: () => Promise<SavedAttorneyPort | null>;
  // The verified client of this request: every use case here re-verifies it.
  readonly clientIntake: ClientIntakeSources;
};

export const SAVED_LIST_COLUMNS = Object.freeze([
  "display_position",
  "attorney_id",
  "display_name",
  "headline",
  "years_experience",
  "practice_areas",
  "available_now",
  "has_scheduled_availability",
  "more_after",
  "jurisdiction_id",
  "jurisdiction_name",
  "saved_at",
]);
export const SAVED_KEY_COLUMNS = Object.freeze([
  "attorney_id",
  "jurisdiction_id",
]);

export type SavedAttorney = {
  readonly attorneyId: string;
  readonly displayName: string;
  readonly headline: string | null;
  readonly yearsExperience: number | null;
  readonly practiceAreas: readonly string[];
  readonly availableNow: boolean;
  readonly scheduledAvailability: boolean;
  readonly jurisdictionId: string;
  readonly jurisdictionName: string;
  readonly savedAt: string;
};

function readSaved(row: unknown): SavedAttorney | null {
  const fields = readExact(row, SAVED_LIST_COLUMNS);
  if (fields === null) {
    return null;
  }
  const attorneyId = fields.get("attorney_id");
  const displayName = fields.get("display_name");
  const headline = fields.get("headline");
  const years = fields.get("years_experience");
  const areas = fields.get("practice_areas");
  const now = fields.get("available_now");
  const scheduled = fields.get("has_scheduled_availability");
  const jurisdictionId = fields.get("jurisdiction_id");
  const jurisdictionName = fields.get("jurisdiction_name");
  const savedAt = fields.get("saved_at");
  if (
    !isUuid(attorneyId) ||
    !isText(displayName, 200) ||
    !(headline === null || isText(headline, 300)) ||
    !isYears(years) ||
    !isNameList(areas, 50) ||
    typeof now !== "boolean" ||
    typeof scheduled !== "boolean" ||
    !isUuid(jurisdictionId) ||
    !isText(jurisdictionName, 200) ||
    !isTimestamp(savedAt)
  ) {
    return null;
  }
  return Object.freeze({
    attorneyId,
    displayName,
    headline,
    yearsExperience: years,
    practiceAreas: Object.freeze([...areas]),
    availableNow: now,
    scheduledAvailability: scheduled,
    jurisdictionId,
    jurisdictionName,
    savedAt,
  });
}

// The key of one saved attorney in one jurisdiction.
export function savedKeyOf(attorneyId: string, jurisdictionId: string): string {
  return `${attorneyId}:${jurisdictionId}`;
}

export type SavedKeysView =
  | { readonly status: "ready"; readonly keys: ReadonlySet<string> }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" };

const DENIED: { readonly status: "denied" } = Object.freeze({
  status: "denied",
});

const KEYS_UNAVAILABLE: SavedKeysView = Object.freeze({
  status: "unavailable",
});

// The caller's saved (attorney, jurisdiction) pairs, to draw a bookmark
// pressed. Unreadable (or not a client): unavailable, and nothing is drawn
// as saved.
export async function resolveSavedKeys(
  sources: SavedAttorneySources,
): Promise<SavedKeysView> {
  try {
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return client.status === "denied" ? DENIED : KEYS_UNAVAILABLE;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return KEYS_UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(() => port.keys()));
    if (rows === null || rows.length > MAX_SAVED_ATTORNEYS) {
      return KEYS_UNAVAILABLE;
    }
    const keys = new Set<string>();
    for (const row of rows) {
      const fields = readExact(row, SAVED_KEY_COLUMNS);
      const attorneyId = fields?.get("attorney_id");
      const jurisdictionId = fields?.get("jurisdiction_id");
      if (!isUuid(attorneyId) || !isUuid(jurisdictionId)) {
        return KEYS_UNAVAILABLE;
      }
      keys.add(savedKeyOf(attorneyId, jurisdictionId));
    }
    return Object.freeze({ status: "ready", keys });
  } catch {
    return KEYS_UNAVAILABLE;
  }
}

export type SavedCard = {
  readonly attorney: SavedAttorney;
  readonly details: CardDetails | null;
  readonly rating: CardRating | null;
};

export type SavedAttorneysView =
  | { readonly status: "ready"; readonly cards: readonly SavedCard[] }
  | { readonly status: "sign-in-required" }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" };

const LIST_UNAVAILABLE: SavedAttorneysView = Object.freeze({
  status: "unavailable",
});

// The caller's saved attorneys that are still listed, newest first, each with
// the public card facts of its jurisdiction. A card fact that cannot be read
// is left out of that card (as the directory does), never invented.
export async function resolveSavedAttorneys(
  sources: SavedAttorneySources,
  discovery: Pick<DiscoverySources, "reads">,
): Promise<SavedAttorneysView> {
  try {
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return client.status === "sign-in-required"
        ? Object.freeze({ status: "sign-in-required" })
        : client.status === "denied"
          ? DENIED
          : LIST_UNAVAILABLE;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return LIST_UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(() => port.cards()));
    if (rows === null || rows.length > MAX_SAVED_ATTORNEYS) {
      return LIST_UNAVAILABLE;
    }
    const saved = readRows(rows, readSaved);
    if (
      saved === null ||
      new Set(
        saved.map((entry) =>
          savedKeyOf(entry.attorneyId, entry.jurisdictionId),
        ),
      ).size !== saved.length
    ) {
      return LIST_UNAVAILABLE;
    }
    const reads = await portFrom(discovery.reads);
    const byJurisdiction = new Map<string, SavedAttorney[]>();
    for (const entry of saved) {
      const group = byJurisdiction.get(entry.jurisdictionId) ?? [];
      group.push(entry);
      byJurisdiction.set(entry.jurisdictionId, group);
    }
    const facts = new Map<
      string,
      { details: CardDetails | null; rating: CardRating | null }
    >();
    await Promise.all(
      [...byJurisdiction].map(async ([jurisdictionId, group]) => {
        const ids = group.map((entry) => entry.attorneyId);
        const [details, ratings] =
          reads === null
            ? [new Map<string, CardDetails>(), new Map<string, CardRating>()]
            : await Promise.all([
                cardDetailsOf(reads as DiscoveryReads, jurisdictionId, ids)
                  .then((read) =>
                    withTalkLengths(
                      reads as DiscoveryReads,
                      jurisdictionId,
                      group,
                      read,
                    ),
                  )
                  .catch(() => new Map<string, CardDetails>()),
                cardRatingsOf(
                  reads as DiscoveryReads,
                  jurisdictionId,
                  ids,
                ).catch(() => new Map<string, CardRating>()),
              ]);
        for (const entry of group) {
          facts.set(savedKeyOf(entry.attorneyId, jurisdictionId), {
            details: details.get(entry.attorneyId) ?? null,
            rating: ratings.get(entry.attorneyId) ?? null,
          });
        }
      }),
    );
    return Object.freeze({
      status: "ready",
      cards: Object.freeze(
        saved.map((attorney) =>
          Object.freeze({
            attorney,
            details:
              facts.get(
                savedKeyOf(attorney.attorneyId, attorney.jurisdictionId),
              )?.details ?? null,
            rating:
              facts.get(
                savedKeyOf(attorney.attorneyId, attorney.jurisdictionId),
              )?.rating ?? null,
          }),
        ),
      ),
    });
  } catch {
    return LIST_UNAVAILABLE;
  }
}

// What a save or remove answered.
export type SavedActionState =
  | { readonly status: "idle" }
  | {
      readonly status:
        | "saved"
        | "removed"
        | "unchanged"
        | "invalid"
        | "denied"
        | "limit"
        | "unlisted"
        | "unavailable";
    };

export const INITIAL_SAVED_ACTION_STATE: SavedActionState = Object.freeze({
  status: "idle",
});

const OUTCOMES: Readonly<Record<string, SavedActionState>> = Object.freeze({
  saved: Object.freeze({ status: "saved" }),
  removed: Object.freeze({ status: "removed" }),
  unchanged: Object.freeze({ status: "unchanged" }),
  invalid: Object.freeze({ status: "invalid" }),
  denied: Object.freeze({ status: "denied" }),
  limit: Object.freeze({ status: "limit" }),
  // The database's "unavailable": the attorney is not listed in the
  // jurisdiction now.
  unavailable: Object.freeze({ status: "unlisted" }),
});
const UNAVAILABLE: SavedActionState = Object.freeze({ status: "unavailable" });
const INVALID: SavedActionState = OUTCOMES.invalid;

function onlyText(formData: unknown, name: string): string | null {
  if (!(formData instanceof FormData)) {
    return null;
  }
  const values = formData.getAll(name);
  return values.length === 1 && typeof values[0] === "string"
    ? values[0]
    : null;
}

// Saves ("save" = "on") or removes ("save" = "off") one attorney in one
// jurisdiction for the signed-in client.
export async function setSavedAttorney(
  sources: SavedAttorneySources,
  formData: unknown,
): Promise<SavedActionState> {
  try {
    const client = await verifiedClientOf(sources.clientIntake);
    if (!("clientId" in client)) {
      return client.status === "denied" ? OUTCOMES.denied : UNAVAILABLE;
    }
    const attorneyId = onlyText(formData, "attorney");
    const jurisdictionId = onlyText(formData, "jurisdiction");
    const save = onlyText(formData, "save");
    if (
      !isUuid(attorneyId) ||
      !isUuid(jurisdictionId) ||
      (save !== "on" && save !== "off")
    ) {
      return INVALID;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const answer = await attempt(() =>
      port.set(attorneyId, jurisdictionId, save === "on"),
    );
    return typeof answer === "string" && Object.hasOwn(OUTCOMES, answer)
      ? OUTCOMES[answer]
      : UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  }
}
