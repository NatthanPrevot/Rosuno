// The attorney profile photo (DEV-001 pass 5, Feature 4).
//
// Provider-neutral and injectable. An attorney may keep one profile photo:
// a PNG, JPEG or WebP image recognized by its own signature, inspected and
// stripped of its metadata here with the appearance studio's inspector (no
// SVG, GIF or animation, at most 900,000 bytes), at least 128 pixels each
// way. Uploads are offered only while a profile_photo configuration is in
// force (no configuration: no uploads); when it names an acknowledgment, the
// attorney must confirm it; when it requires review, review staff publish or
// reject the photo before anyone else sees it. The database decides every
// change again for the request's own session (aal2, the caller's own
// profile; for a decision the global verification grant and never the
// caller's own profile) and checks the bytes, size, dimensions and digest
// itself; nothing the browser sends names an identity or a state.
//
// A photo is served only by the same-origin photo route at
// /attorneys/<attorney>/photo/<sha256>.<png|jpg|webp>: publicly (cached
// privately and revalidated on every load) while it is published and the
// attorney is publicly listed; otherwise privately to its owner and to
// reviewers who may see the profile; otherwise not at all. The public
// digests read gives the directory and profile pages each listed attorney's
// published photo in one call per page.

import {
  base64Of,
  bytesOfDatabaseBase64,
  inspectImage,
  MAX_ASSET_BYTES,
  type AssetMediaType,
  type ImageProblem,
} from "./appearance-image.ts";
import {
  attempt,
  confirmedAccountOf,
  DENIED,
  portFrom,
  rowsOf,
  SIGN_IN_REQUIRED,
  UNAVAILABLE,
  type AccountSource,
  type Refusal,
  type RowsResult,
} from "./professional-identity.ts";
import {
  isOneOf,
  isTimestamp,
  isUuid,
  readExact,
} from "./professional-records.ts";
import type { StepUpRequired } from "./session-assurance.ts";
import type { ServerSessionSource } from "./session.ts";
import type { StaffActionState } from "./staff-verification.ts";

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export const PHOTO_MIN_DIMENSION = 128;
export const PHOTO_MAX_BYTES = MAX_ASSET_BYTES;
export const PHOTO_MEDIA_TYPES: readonly AssetMediaType[] = Object.freeze([
  "image/png",
  "image/jpeg",
  "image/webp",
]);
export const PHOTO_ACCEPT = PHOTO_MEDIA_TYPES.join(",");

export const PHOTO_STATES = Object.freeze([
  "pending_review",
  "published",
  "rejected",
] as const);
export type PhotoState = (typeof PHOTO_STATES)[number];

export const CONFIGURATION_OUTCOMES = Object.freeze([
  "selected",
  "none",
  "configuration_unavailable",
] as const);
export type ConfigurationOutcome = (typeof CONFIGURATION_OUTCOMES)[number];

// Every fixed answer of the photo functions.
export const PHOTO_OUTCOMES = Object.freeze([
  "applied",
  "unchanged",
  "invalid",
  "denied",
  "configuration_unavailable",
  "rate_limited",
  "locked",
  "conflict",
] as const);
export type PhotoOutcome = (typeof PHOTO_OUTCOMES)[number];

// The photo route's extension for each stored type (a fixed table).
export const PHOTO_EXTENSIONS: Readonly<Record<AssetMediaType, string>> =
  Object.freeze({
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
  });

const SHA256 = /^[0-9a-f]{64}$/;
const ASSET_NAME = /^([0-9a-f]{64})\.(png|jpg|webp)$/;
const MEDIA_OF_EXTENSION: Readonly<Record<string, AssetMediaType>> =
  Object.freeze({ png: "image/png", jpg: "image/jpeg", webp: "image/webp" });

export function isPhotoDigest(value: unknown): value is string {
  return typeof value === "string" && SHA256.test(value);
}

function isMediaType(value: unknown): value is AssetMediaType {
  return isOneOf(PHOTO_MEDIA_TYPES, value);
}

// The photo route's address for one stored photo.
export function photoPathOf(
  attorneyId: string,
  sha256: string,
  mediaType: AssetMediaType,
): string {
  return `/attorneys/${attorneyId}/photo/${sha256}.${PHOTO_EXTENSIONS[mediaType]}`;
}

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

export type AttorneyPhotoReads = {
  // The configuration in force for the caller (an attorney at aal2).
  readonly requirements: () => Promise<RowsResult>;
  // The caller's own photo.
  readonly status: () => Promise<RowsResult>;
  // One photo's bytes, as the database decides the caller may see them.
  readonly content: (attorneyId: string, sha256: string) => Promise<RowsResult>;
  // The published photos of publicly listed attorneys (at most 50 ids).
  readonly publicDigests: (
    attorneyIds: readonly string[],
  ) => Promise<RowsResult>;
  // One attorney's photo for a reviewer who may see the profile.
  readonly staffPhoto: (attorneyId: string) => Promise<RowsResult>;
};

export type PhotoAnswer =
  | {
      readonly kind: "outcome";
      readonly outcome: PhotoOutcome;
      readonly sha256: string | null;
    }
  | { readonly kind: "rejected" }
  | { readonly kind: "unreadable" };

export type PhotoSaveInput = {
  readonly mediaType: AssetMediaType;
  readonly width: number;
  readonly height: number;
  readonly contentBase64: string;
  readonly acknowledged: boolean;
};

export type PhotoDecision = "publish" | "reject";

export type AttorneyPhotoWrites = {
  readonly save: (input: PhotoSaveInput) => Promise<PhotoAnswer>;
  readonly remove: () => Promise<PhotoAnswer>;
  readonly decide: (
    attorneyId: string,
    sha256: string,
    decision: PhotoDecision,
    note: string | null,
  ) => Promise<PhotoAnswer>;
};

export type AttorneyPhotoSources = {
  readonly session: ServerSessionSource;
  readonly account: AccountSource;
  readonly reads: () => Promise<AttorneyPhotoReads | null>;
  readonly writes: () => Promise<AttorneyPhotoWrites | null>;
};

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

export type PhotoConfiguration = {
  readonly outcome: ConfigurationOutcome;
  readonly reviewRequired: boolean;
  readonly acknowledgmentText: string | null;
};

export type PhotoRecord = {
  readonly state: PhotoState;
  readonly sha256: string;
  readonly mediaType: AssetMediaType;
  readonly updatedAt: string;
};

export function readConfiguration(row: unknown): PhotoConfiguration | null {
  const f = readExact(row, [
    "outcome",
    "review_required",
    "acknowledgment_text",
  ]);
  const outcome = f?.get("outcome");
  const review = f?.get("review_required");
  const text = f?.get("acknowledgment_text");
  if (f === null || !isOneOf(CONFIGURATION_OUTCOMES, outcome)) {
    return null;
  }
  if (outcome !== "selected") {
    return review === null && text === null
      ? Object.freeze({
          outcome,
          reviewRequired: false,
          acknowledgmentText: null,
        })
      : null;
  }
  if (
    typeof review !== "boolean" ||
    !(
      text === null ||
      (typeof text === "string" && text.length >= 1 && text.length <= 1000)
    )
  ) {
    return null;
  }
  return Object.freeze({
    outcome,
    reviewRequired: review,
    acknowledgmentText: text as string | null,
  });
}

export function readPhotoRecord(row: unknown): PhotoRecord | null {
  const f = readExact(row, ["state", "sha256", "media_type", "updated_at"]);
  const state = f?.get("state");
  const sha256 = f?.get("sha256");
  const mediaType = f?.get("media_type");
  const updatedAt = f?.get("updated_at");
  if (
    f === null ||
    !isOneOf(PHOTO_STATES, state) ||
    !isPhotoDigest(sha256) ||
    !isMediaType(mediaType) ||
    !isTimestamp(updatedAt)
  ) {
    return null;
  }
  return Object.freeze({ state, sha256, mediaType, updatedAt });
}

// At most one row, read strictly: undefined when unreadable.
function oneOf<T>(
  rows: readonly unknown[] | null,
  reader: (row: unknown) => T | null,
): T | null | undefined {
  if (rows === null || rows.length > 1) {
    return undefined;
  }
  if (rows.length === 0) {
    return null;
  }
  return reader(rows[0]) ?? undefined;
}

// ---------------------------------------------------------------------------
// The attorney's own photo
// ---------------------------------------------------------------------------

export type OwnPhotoView =
  | {
      readonly status: "ready";
      readonly configuration: PhotoConfiguration;
      readonly photo: (PhotoRecord & { readonly path: string }) | null;
    }
  | Refusal;

// The configuration in force and the attorney's own photo, with the address
// of its private preview. The attorney id only builds that address; the
// database decides who may see the photo.
export async function resolveOwnPhoto(
  sources: AttorneyPhotoSources,
  attorneyId: unknown,
): Promise<OwnPhotoView> {
  try {
    if (!isUuid(attorneyId)) {
      return UNAVAILABLE;
    }
    const account = await confirmedAccountOf(sources.session, sources.account);
    if ("status" in account) {
      return account;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const [requirements, status] = await Promise.all([
      attempt(() => reads.requirements()),
      attempt(() => reads.status()),
    ]);
    const configuration = oneOf(rowsOf(requirements), readConfiguration);
    const photo = oneOf(rowsOf(status), readPhotoRecord);
    if (configuration === undefined || photo === undefined) {
      return UNAVAILABLE;
    }
    if (configuration === null) {
      // Not an attorney who may keep a photo now (or not stepped up).
      return DENIED;
    }
    return Object.freeze({
      status: "ready",
      configuration,
      photo:
        photo === null
          ? null
          : Object.freeze({
              ...photo,
              path: photoPathOf(attorneyId, photo.sha256, photo.mediaType),
            }),
    });
  } catch {
    return UNAVAILABLE;
  }
}

export type AttorneyPhotoActionState =
  | { readonly status: "idle" }
  | { readonly status: "saved"; readonly change: "uploaded" | "removed" }
  | { readonly status: "image"; readonly problem: ImageProblem }
  | { readonly status: "acknowledgment-required" }
  | { readonly status: "not-offered" }
  | { readonly status: "rate-limited" }
  | { readonly status: "unconfirmed" }
  | typeof SIGN_IN_REQUIRED
  | typeof DENIED
  | typeof UNAVAILABLE
  | StepUpRequired;

export const INITIAL_PHOTO_STATE: AttorneyPhotoActionState = Object.freeze({
  status: "idle",
});

const imageProblem = (problem: ImageProblem): AttorneyPhotoActionState =>
  Object.freeze({ status: "image", problem });
const NOT_OFFERED = Object.freeze({ status: "not-offered" } as const);
const RATE_LIMITED = Object.freeze({ status: "rate-limited" } as const);
const UNCONFIRMED = Object.freeze({ status: "unconfirmed" } as const);
const ACKNOWLEDGMENT_REQUIRED = Object.freeze({
  status: "acknowledgment-required",
} as const);

function photoState(
  answer: PhotoAnswer,
  change: "uploaded" | "removed",
): AttorneyPhotoActionState {
  if (answer.kind === "rejected") {
    return UNAVAILABLE;
  }
  if (answer.kind !== "outcome") {
    return UNCONFIRMED;
  }
  switch (answer.outcome) {
    case "applied":
      return Object.freeze({ status: "saved", change });
    case "unchanged":
      return change === "removed"
        ? Object.freeze({ status: "saved", change })
        : UNCONFIRMED;
    case "invalid":
      return imageProblem("invalid");
    case "denied":
      return DENIED;
    case "configuration_unavailable":
      return NOT_OFFERED;
    case "rate_limited":
      return RATE_LIMITED;
    default:
      return UNCONFIRMED;
  }
}

// The one uploaded file of a form, or null.
function uploadedFile(formData: FormData): File | null {
  const values = formData.getAll("photo");
  return values.length === 1 && values[0] instanceof File ? values[0] : null;
}

// Whether the image may be offered as a profile photo: the inspector's
// verdict, then the photo's own minimum size.
export function inspectPhoto(bytes: unknown):
  | {
      readonly status: "ok";
      readonly mediaType: AssetMediaType;
      readonly width: number;
      readonly height: number;
      readonly bytes: Uint8Array;
    }
  | { readonly status: ImageProblem } {
  const image = inspectImage(bytes);
  if (image.status !== "ok") {
    return image;
  }
  if (image.width < PHOTO_MIN_DIMENSION || image.height < PHOTO_MIN_DIMENSION) {
    return Object.freeze({ status: "dimensions" });
  }
  return image;
}

// Whether the configured acknowledgment, if any, was confirmed.
export function acknowledgmentMet(
  configuration: PhotoConfiguration,
  confirmed: boolean,
): boolean {
  return configuration.acknowledgmentText === null || confirmed;
}

// Saves the attorney's profile photo (replacing any earlier one).
export async function uploadAttorneyPhoto(
  sources: AttorneyPhotoSources,
  formData: unknown,
): Promise<AttorneyPhotoActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const file = uploadedFile(formData);
    if (file === null || file.size < 1) {
      return imageProblem("invalid");
    }
    if (file.size > PHOTO_MAX_BYTES) {
      return imageProblem("too_large");
    }
    const ack = formData.getAll("acknowledged");
    const confirmed = ack.length === 1 && ack[0] === "yes";
    const account = await confirmedAccountOf(sources.session, sources.account);
    if ("status" in account) {
      return account;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const configuration = oneOf(
      rowsOf(await attempt(() => reads.requirements())),
      readConfiguration,
    );
    if (configuration === undefined) {
      return UNAVAILABLE;
    }
    if (configuration === null) {
      return DENIED;
    }
    if (configuration.outcome !== "selected") {
      return NOT_OFFERED;
    }
    if (!acknowledgmentMet(configuration, confirmed)) {
      return ACKNOWLEDGMENT_REQUIRED;
    }
    const image = inspectPhoto(new Uint8Array(await file.arrayBuffer()));
    if (image.status !== "ok") {
      return imageProblem(image.status);
    }
    const writes = await portFrom(sources.writes);
    if (writes === null) {
      return UNAVAILABLE;
    }
    const answer = await attempt(() =>
      writes.save({
        mediaType: image.mediaType,
        width: image.width,
        height: image.height,
        contentBase64: base64Of(image.bytes),
        acknowledged: confirmed,
      }),
    );
    return photoState(
      (answer ?? { kind: "unreadable" }) as PhotoAnswer,
      "uploaded",
    );
  } catch {
    return UNAVAILABLE;
  }
}

// Removes the attorney's profile photo (its bytes are deleted).
export async function removeAttorneyPhoto(
  sources: AttorneyPhotoSources,
  formData: unknown,
): Promise<AttorneyPhotoActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const account = await confirmedAccountOf(sources.session, sources.account);
    if ("status" in account) {
      return account;
    }
    const writes = await portFrom(sources.writes);
    if (writes === null) {
      return UNAVAILABLE;
    }
    const answer = await attempt(() => writes.remove());
    return photoState(
      (answer ?? { kind: "unreadable" }) as PhotoAnswer,
      "removed",
    );
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// Staff
// ---------------------------------------------------------------------------

export type StaffPhotoView =
  | {
      readonly status: "ready";
      readonly photo: (PhotoRecord & { readonly path: string }) | null;
    }
  | Refusal;

// One attorney's photo for the verification review (the database answers
// only for a reviewer who may see the profile).
export async function resolveStaffPhoto(
  sources: AttorneyPhotoSources,
  attorneyId: unknown,
): Promise<StaffPhotoView> {
  try {
    if (!isUuid(attorneyId)) {
      return UNAVAILABLE;
    }
    const account = await confirmedAccountOf(sources.session, sources.account);
    if ("status" in account) {
      return account;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const photo = oneOf(
      rowsOf(await attempt(() => reads.staffPhoto(attorneyId))),
      readPhotoRecord,
    );
    if (photo === undefined) {
      return UNAVAILABLE;
    }
    return Object.freeze({
      status: "ready",
      photo:
        photo === null
          ? null
          : Object.freeze({
              ...photo,
              path: photoPathOf(attorneyId, photo.sha256, photo.mediaType),
            }),
    });
  } catch {
    return UNAVAILABLE;
  }
}

const NOTE_MAX = 1000;

// Publishes or rejects one pending photo at the digest the reviewer saw.
export async function decideAttorneyPhoto(
  sources: AttorneyPhotoSources,
  formData: unknown,
): Promise<StaffActionState> {
  try {
    if (!(formData instanceof FormData)) {
      return UNAVAILABLE;
    }
    const field = (name: string): string | null => {
      const values = formData.getAll(name);
      return values.length === 1 && typeof values[0] === "string"
        ? values[0]
        : null;
    };
    const attorney = field("attorney");
    const sha256 = field("photo");
    const decision = field("decision");
    const noteText = (field("note") ?? "").trim();
    if (
      !isUuid(attorney) ||
      !isPhotoDigest(sha256) ||
      !(decision === "publish" || decision === "reject")
    ) {
      return UNAVAILABLE;
    }
    if (
      noteText.length > NOTE_MAX ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(noteText)
    ) {
      return Object.freeze({
        status: "invalid",
        fieldErrors: Object.freeze({
          note: Object.freeze([`Keep the note to ${NOTE_MAX} characters.`]),
        }),
      });
    }
    const account = await confirmedAccountOf(sources.session, sources.account);
    if ("status" in account) {
      return account;
    }
    const writes = await portFrom(sources.writes);
    if (writes === null) {
      return UNAVAILABLE;
    }
    const answer = (await attempt(() =>
      writes.decide(
        attorney,
        sha256,
        decision,
        noteText === "" ? null : noteText,
      ),
    )) as PhotoAnswer | undefined;
    if (answer?.kind === "rejected") {
      return UNAVAILABLE;
    }
    if (answer?.kind !== "outcome") {
      return UNCONFIRMED;
    }
    switch (answer.outcome) {
      case "applied":
        return Object.freeze({ status: "recorded" });
      case "denied":
        return DENIED;
      case "locked":
        return Object.freeze({ status: "locked" });
      case "conflict":
        return Object.freeze({ status: "not-saved" });
      case "invalid":
        return UNAVAILABLE;
      default:
        return UNCONFIRMED;
    }
  } catch {
    return UNAVAILABLE;
  }
}

// ---------------------------------------------------------------------------
// Public reads and the photo route
// ---------------------------------------------------------------------------

export const PUBLIC_DIGESTS_MAX = 50;

// The photo addresses of the listed attorneys among these ids (published
// photos only), from one read; an empty map when it cannot be read, so the
// page shows initials instead.
export async function resolvePublicPhotoPaths(
  sources: Pick<AttorneyPhotoSources, "reads">,
  attorneyIds: readonly unknown[],
): Promise<ReadonlyMap<string, string>> {
  const empty: ReadonlyMap<string, string> = new Map();
  try {
    const ids = [...new Set(attorneyIds.filter(isUuid))].slice(
      0,
      PUBLIC_DIGESTS_MAX,
    );
    if (ids.length === 0) {
      return empty;
    }
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return empty;
    }
    const rows = rowsOf(await attempt(() => reads.publicDigests(ids)));
    if (rows === null || rows.length > ids.length) {
      return empty;
    }
    const paths = new Map<string, string>();
    for (const row of rows) {
      const f = readExact(row, ["attorney_id", "sha256", "media_type"]);
      const id = f?.get("attorney_id");
      const sha256 = f?.get("sha256");
      const mediaType = f?.get("media_type");
      if (
        f === null ||
        !isUuid(id) ||
        !ids.includes(id) ||
        !isPhotoDigest(sha256) ||
        !isMediaType(mediaType) ||
        paths.has(id)
      ) {
        return empty;
      }
      paths.set(id, photoPathOf(id, sha256, mediaType));
    }
    return paths;
  } catch {
    return empty;
  }
}

export type PhotoContentView =
  | {
      readonly status: "ready";
      // "public": published and the attorney is publicly listed;
      // "private": its owner or a reviewer who may see the profile.
      readonly cacheClass: "public" | "private";
      readonly sha256: string;
      readonly mediaType: AssetMediaType;
      readonly bytes: Uint8Array;
    }
  | { readonly status: "not-found" }
  | typeof UNAVAILABLE;

const NOT_FOUND = Object.freeze({ status: "not-found" } as const);

// One photo by attorney and asset name (<sha256>.<png|jpg|webp>), as the
// database decides the request's own session may see it. The extension
// must match the stored type; anything else is not found.
export async function readAttorneyPhoto(
  sources: Pick<AttorneyPhotoSources, "reads">,
  attorneyId: unknown,
  asset: unknown,
): Promise<PhotoContentView> {
  try {
    const match = typeof asset === "string" ? ASSET_NAME.exec(asset) : null;
    if (!isUuid(attorneyId) || match === null) {
      return NOT_FOUND;
    }
    const [, sha256, extension] = match;
    const reads = await portFrom(sources.reads);
    if (reads === null) {
      return UNAVAILABLE;
    }
    const rows = rowsOf(await attempt(() => reads.content(attorneyId, sha256)));
    if (rows === null || rows.length > 1) {
      return UNAVAILABLE;
    }
    if (rows.length === 0) {
      return NOT_FOUND;
    }
    const f = readExact(rows[0], [
      "media_type",
      "content_base64",
      "cache_class",
    ]);
    const mediaType = f?.get("media_type");
    const cacheClass = f?.get("cache_class");
    // attorney_profile_photo_content answers encode(content, 'base64'), which
    // PostgreSQL wraps with a line feed every 76 characters; exactly that
    // layout is unwrapped, everything else stays strict.
    const bytes = bytesOfDatabaseBase64(f?.get("content_base64"));
    if (
      f === null ||
      !isMediaType(mediaType) ||
      !(cacheClass === "public" || cacheClass === "private") ||
      bytes === null ||
      bytes.length < 1 ||
      bytes.length > PHOTO_MAX_BYTES
    ) {
      return UNAVAILABLE;
    }
    if (MEDIA_OF_EXTENSION[extension] !== mediaType) {
      return NOT_FOUND;
    }
    return Object.freeze({
      status: "ready",
      cacheClass,
      sha256,
      mediaType,
      bytes,
    });
  } catch {
    return UNAVAILABLE;
  }
}
