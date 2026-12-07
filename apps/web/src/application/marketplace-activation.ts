// The attorney's marketplace activation, "Go live" (DEV-001 release 6, pass
// 18a; owner decision register row 38, approved: an explicit Go live once
// every requirement is met; migration 20261214010000).
//
// Provider-neutral. The read is the database's own answer for the caller's
// own Attorney Profile (attorney_marketplace_activation: the activation
// state, each requirement of going live and the jurisdictions listed now),
// read strictly; the command asks the database to go live or pause
// (attorney_set_marketplace_listing, from a session verified with a second
// factor only), which decides every requirement again. Nothing here makes an
// attorney public: the database lists an attorney only while live and every
// other listing condition holds.

import {
  attempt,
  portFrom,
  rowsOf,
  type RowsResult,
} from "./professional-identity.ts";
import { isUuid, readExact } from "./professional-records.ts";

export const ACTIVATION_COLUMNS = Object.freeze([
  "listing_state",
  "listing_changed_at",
  "profile_state",
  "two_step_enrolled",
  "name_presentable",
  "listable_jurisdictions",
  "listed_jurisdictions",
  "current_offers",
  "weekly_rules",
  "ready",
] as const);

export const LISTING_STATES = Object.freeze([
  "not_live",
  "live",
  "paused",
] as const);
export type ListingState = (typeof LISTING_STATES)[number];

export type MarketplaceActivation =
  | {
      readonly status: "ready";
      readonly listingState: ListingState;
      readonly changedAt: string | null;
      readonly profileState: string;
      readonly twoStepEnrolled: boolean;
      readonly namePresentable: boolean;
      // Where the attorney would be listed but for going live, and where
      // they are listed now (always among the former).
      readonly listable: readonly string[];
      readonly listed: readonly string[];
      readonly currentOffers: number;
      readonly weeklyRules: number;
      // Every requirement of going live is met (the database's answer).
      readonly ready: boolean;
    }
  // The database answered no row: no own profile in a stage it reads, or a
  // session below the preparation scope's assurance.
  | { readonly status: "none" }
  | { readonly status: "unavailable" };

export type ActivationPort = {
  readonly read: () => Promise<RowsResult>;
  // The command's text outcome, or undefined when it is unknown.
  readonly set: (action: ActivationAction) => Promise<unknown>;
};

export type ActivationSources = {
  readonly port: () => Promise<ActivationPort | null>;
};

export const ACTIVATION_ACTIONS = Object.freeze(["go_live", "pause"] as const);
export type ActivationAction = (typeof ACTIVATION_ACTIONS)[number];

const UNAVAILABLE = Object.freeze({ status: "unavailable" } as const);
const NONE = Object.freeze({ status: "none" } as const);

const isCount = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value <= 100;

const isIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= 20 && value.every(isUuid);

// One row of the read, strictly; null when anything does not add up.
export function readActivation(
  row: unknown,
): Extract<MarketplaceActivation, { status: "ready" }> | null {
  const f = readExact(row, ACTIVATION_COLUMNS);
  if (f === null) {
    return null;
  }
  const state = f.get("listing_state");
  const changed = f.get("listing_changed_at");
  const listable = f.get("listable_jurisdictions");
  const listed = f.get("listed_jurisdictions");
  if (
    !LISTING_STATES.some((entry) => entry === state) ||
    !(
      changed === null ||
      (typeof changed === "string" && !Number.isNaN(Date.parse(changed)))
    ) ||
    (state === "not_live") !== (changed === null) ||
    typeof f.get("profile_state") !== "string" ||
    typeof f.get("two_step_enrolled") !== "boolean" ||
    typeof f.get("name_presentable") !== "boolean" ||
    !isIds(listable) ||
    !isIds(listed) ||
    !listed.every((id) => listable.includes(id)) ||
    (state !== "live" && listed.length > 0) ||
    !isCount(f.get("current_offers")) ||
    !isCount(f.get("weekly_rules")) ||
    typeof f.get("ready") !== "boolean"
  ) {
    return null;
  }
  return Object.freeze({
    status: "ready",
    listingState: state as ListingState,
    changedAt: changed as string | null,
    profileState: f.get("profile_state") as string,
    twoStepEnrolled: f.get("two_step_enrolled") as boolean,
    namePresentable: f.get("name_presentable") as boolean,
    listable: Object.freeze([...listable]),
    listed: Object.freeze([...listed]),
    currentOffers: f.get("current_offers") as number,
    weeklyRules: f.get("weekly_rules") as number,
    ready: f.get("ready") as boolean,
  });
}

export async function resolveMarketplaceActivation(
  sources: ActivationSources,
): Promise<MarketplaceActivation> {
  try {
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(() => port.read()));
    if (rows === null || rows.length > 1) {
      return UNAVAILABLE;
    }
    if (rows.length === 0) {
      return NONE;
    }
    return readActivation(rows[0]) ?? UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  }
}

export type ActivationActionState =
  | { readonly status: "idle" }
  | {
      readonly status:
        | "live"
        | "paused"
        | "unchanged"
        | "not-ready"
        | "denied"
        | "unavailable"
        | "step-up-required";
    };

export const INITIAL_ACTIVATION_STATE: ActivationActionState = Object.freeze({
  status: "idle",
});

const OUTCOMES: Readonly<Record<string, ActivationActionState["status"]>> =
  Object.freeze({
    live: "live",
    paused: "paused",
    unchanged: "unchanged",
    not_ready: "not-ready",
    denied: "denied",
    invalid: "unavailable",
  });

// Go live or pause, as the form named it (one fixed field, read strictly).
export async function setMarketplaceListing(
  sources: ActivationSources,
  formData: unknown,
): Promise<ActivationActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const values = formData.getAll("intent");
    const action = values.length === 1 ? values[0] : null;
    if (!ACTIVATION_ACTIONS.some((entry) => entry === action)) {
      return UNAVAILABLE;
    }
    const port = await portFrom(sources.port);
    if (port === null) {
      return UNAVAILABLE;
    }
    const answer = await attempt(() => port.set(action as ActivationAction));
    const status =
      typeof answer === "string" && Object.hasOwn(OUTCOMES, answer)
        ? OUTCOMES[answer]
        : undefined;
    return status === undefined ? UNAVAILABLE : Object.freeze({ status });
  } catch {
    return UNAVAILABLE;
  }
}
