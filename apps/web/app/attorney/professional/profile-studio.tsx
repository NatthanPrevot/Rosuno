"use client";

// The profile studio (DEV-001 release 6, pass 18a; the owner's directive of
// 2026-12-01: "a modern profile editor, not another lengthy administrative
// form"; Attorney.dc.html, Public profile: tabs Basics, Practice and Photo,
// one primary action, and the preview's Full profile, Homepage card and
// Directory card).
//
// One editor for the application's About you section and the approved
// attorney's Public profile: the form's own values feed the canonical
// AttorneyCard and AttorneyProfile beside it (stacked on a phone), so the
// preview follows the name, headline, biography, years in practice, practice
// areas and photo as they change. Choosing a photo shows it at once, privately:
// the file is decoded in the browser (createImageBitmap) and drawn on a
// canvas in the preview, never turned into a URL and never sent until the
// changes are saved (the page's Content-Security-Policy keeps images to the
// site's own origin). Saving posts the existing actions: the profile details
// (saveDetails; only the fields this stage lets the attorney change) and then
// the photo (uploadPhoto, with the configured acknowledgment). In the
// application the section's Continue saves (section-autosave: no second Save
// or Continue here); on the Public profile one "Save changes" does. A
// configured acknowledgment that is an unresolved placeholder is never shown
// as consent (test-configuration.tsx). The preview says once that the
// profile isn't shown to clients yet; it names no internal address.

import { useActionState, useEffect, useRef, useState } from "react";

import type {
  AttorneyPhotoActionState,
  OwnPhotoView,
} from "../../../src/application/attorney-photo.ts";
import {
  INITIAL_PROFESSIONAL_STATE,
  type ProfessionalActionState,
} from "../../../src/application/attorney-professional.ts";
import { FormSubmit } from "../../../src/presentation/app-link.tsx";
import { AttorneyCard } from "../../../src/presentation/attorney-card.tsx";
import { AttorneyPortrait } from "../../../src/presentation/attorney-portrait.tsx";
import { AttorneyProfile } from "../../../src/presentation/attorney-profile.tsx";
import {
  Alert,
  AppLink,
  Button,
  Choice,
  TextAreaField,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import type { PreviewFacts } from "../../../src/presentation/preview-facts.ts";
import {
  markSaved,
  useSectionSaver,
} from "../../../src/presentation/section-autosave.tsx";
import {
  acknowledgmentLabelOf,
  TestMarker,
} from "../../../src/presentation/test-configuration.tsx";
import { removePhoto, saveDetails, uploadPhoto } from "./actions.ts";
import { STUDIO_TABS, type StudioTab } from "./studio-tabs.ts";

const TAB_LABELS: Readonly<Record<StudioTab, string>> = Object.freeze({
  basics: "Basics",
  practice: "Practice",
  photo: "Photo",
});

const PREVIEWS = Object.freeze([
  ["profile", "Full profile"],
  ["home", "Homepage card"],
  ["card", "Directory card"],
] as const);
type Preview = (typeof PREVIEWS)[number][0];

const PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp"];
const PHOTO_MAX_BYTES = 900_000;
const PHOTO_MIN_SIDE = 128;
const INITIAL_PHOTO: AttorneyPhotoActionState = { status: "idle" };

const trimmed = (value: string) => (value.trim() === "" ? null : value.trim());

// The chosen photo, drawn privately on a canvas (centre crop to a square).
function PhotoCanvas({ bitmap }: { readonly bitmap: ImageBitmap }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d") ?? null;
    if (element === null || context === null) {
      return;
    }
    const side = Math.min(bitmap.width, bitmap.height);
    context.clearRect(0, 0, element.width, element.height);
    context.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      element.width,
      element.height,
    );
  }, [bitmap]);
  return (
    <canvas
      ref={canvas}
      className="rz-portrait__img rz-pstudio__canvas"
      width={480}
      height={480}
      aria-hidden="true"
    />
  );
}

function photoProblemText(state: AttorneyPhotoActionState): string | null {
  switch (state.status) {
    case "image":
      return "This image can't be used. Use a still PNG, JPEG or WebP image of at most 900 KB, at least 128 pixels wide and tall.";
    case "acknowledgment-required":
      return "Confirm the statement before your photo is sent.";
    case "not-offered":
      return "Profile photos aren't available on Rosuno yet.";
    case "rate-limited":
      return "Too many photos were sent today. Please try again tomorrow.";
    case "unconfirmed":
      return "Your photo may or may not have been saved. Refresh the page to see it.";
    case "step-up-required":
      return "Confirm your sign-in with your authenticator app, then try again.";
    case "sign-in-required":
      return "Your session has ended. Sign in again to continue.";
    case "denied":
    case "unavailable":
      return "Your photo couldn't be saved right now. Please try again later.";
    default:
      return null;
  }
}

function detailsProblemText(state: ProfessionalActionState): string | null {
  switch (state.status) {
    case "invalid":
      return (
        state.fieldErrors.headline?.[0] ??
        state.fieldErrors.bio?.[0] ??
        state.fieldErrors.display_name?.[0] ??
        "Some details need attention before they can be saved."
      );
    case "locked":
      return "These details can't be changed at your application's current stage.";
    case "step-up-required":
      return "Confirm your sign-in with your authenticator app, then try again.";
    case "sign-in-required":
      return "Your session has ended. Sign in again to continue.";
    case "saved":
    case "idle":
      return null;
    default:
      return "Your changes couldn't be saved right now. Please try again.";
  }
}

export function ProfileStudio({
  mode,
  facts,
  displayName,
  yearsExperience,
  headline: savedHeadline,
  bio: savedBio,
  nameEditable,
  detailsEditable,
  photo,
  practiceHref,
  personalHref,
  testEnvironment,
  initialTab = "basics",
}: {
  // "application": the application's About you (saved by the section's
  // Continue); "public": the approved attorney's Public profile (one Save).
  readonly mode: "application" | "public";
  readonly facts: PreviewFacts;
  readonly displayName: string;
  readonly yearsExperience: string;
  readonly headline: string;
  readonly bio: string;
  // The name is the attorney's to change here (the Public profile); in the
  // application it belongs to Personal information.
  readonly nameEditable: boolean;
  // The headline and biography can be saved at this stage.
  readonly detailsEditable: boolean;
  readonly photo: OwnPhotoView;
  readonly practiceHref: string;
  readonly personalHref: string | null;
  readonly testEnvironment: boolean;
  readonly initialTab?: StudioTab;
}) {
  const [tab, setTab] = useState<StudioTab>(initialTab);
  const [preview, setPreview] = useState<Preview>("profile");
  const [name, setName] = useState(displayName);
  const [headline, setHeadline] = useState(savedHeadline);
  const [bio, setBio] = useState(savedBio);
  const [file, setFile] = useState<File | null>(null);
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [detailsState, setDetailsState] = useState<ProfessionalActionState>(
    INITIAL_PROFESSIONAL_STATE,
  );
  const [photoState, setPhotoState] =
    useState<AttorneyPhotoActionState>(INITIAL_PHOTO);
  const [removeState, removeAction, removing] = useActionState(
    removePhoto,
    INITIAL_PHOTO,
  );
  const fileInput = useRef<HTMLInputElement>(null);

  const ready = photo.status === "ready" ? photo : null;
  const offered = ready?.configuration.outcome === "selected";
  const acknowledgmentText = ready?.configuration.acknowledgmentText ?? null;
  const acknowledgmentLabel =
    acknowledgmentText === null
      ? null
      : acknowledgmentLabelOf(acknowledgmentText, testEnvironment);
  // In Production a placeholder acknowledgment can't be met: no upload.
  const uploadBlocked =
    acknowledgmentText !== null && acknowledgmentLabel === null;
  const detailsChanged =
    (nameEditable && name !== displayName) ||
    headline !== savedHeadline ||
    bio !== savedBio;
  const changed = detailsChanged || file !== null;

  useEffect(() => () => bitmap?.close(), [bitmap]);

  const choose = async (chosen: File | null) => {
    setFileProblem(null);
    setPhotoState(INITIAL_PHOTO);
    if (chosen === null) {
      return;
    }
    if (!PHOTO_TYPES.includes(chosen.type)) {
      setFileProblem(
        "Use a PNG, JPEG or WebP image. SVG and GIF aren't accepted.",
      );
      return;
    }
    if (chosen.size < 1 || chosen.size > PHOTO_MAX_BYTES) {
      setFileProblem("Use an image of at most 900 KB.");
      return;
    }
    try {
      const decoded = await createImageBitmap(chosen);
      if (decoded.width < PHOTO_MIN_SIDE || decoded.height < PHOTO_MIN_SIDE) {
        decoded.close();
        setFileProblem("Use an image at least 128 pixels wide and tall.");
        return;
      }
      setBitmap(decoded);
      setFile(chosen);
    } catch {
      setFileProblem(
        "This image couldn't be read. Try another PNG, JPEG or WebP file.",
      );
    }
  };

  const discard = () => {
    setName(displayName);
    setHeadline(savedHeadline);
    setBio(savedBio);
    setFile(null);
    setBitmap(null);
    setFileProblem(null);
    setAcknowledged(false);
    if (fileInput.current !== null) {
      fileInput.current.value = "";
    }
  };

  // Saves the details (when changed), then the photo (when chosen). True
  // only when everything asked was saved.
  const save = async (): Promise<boolean> => {
    setSaving(true);
    try {
      if (detailsChanged && detailsEditable) {
        const form = new FormData();
        if (nameEditable) {
          form.set("display_name", name);
        }
        form.set("headline", headline);
        form.set("bio", bio);
        const result = await saveDetails(INITIAL_PROFESSIONAL_STATE, form);
        setDetailsState(result);
        if (result.status !== "saved") {
          setTab("basics");
          return false;
        }
      }
      if (file !== null) {
        if (uploadBlocked || (acknowledgmentText !== null && !acknowledged)) {
          setTab("photo");
          setFileProblem(
            uploadBlocked
              ? "Photo uploads aren't available yet."
              : "Confirm the statement before your photo is sent.",
          );
          return false;
        }
        const form = new FormData();
        form.set("photo", file);
        if (acknowledgmentText !== null) {
          form.set("acknowledged", "yes");
        }
        const result = await uploadPhoto(INITIAL_PHOTO, form);
        setPhotoState(result);
        if (result.status !== "saved") {
          setTab("photo");
          return false;
        }
        setFile(null);
        setAcknowledged(false);
        if (fileInput.current !== null) {
          fileInput.current.value = "";
        }
      }
      markSaved();
      return true;
    } finally {
      setSaving(false);
    }
  };

  // The application's section saves this studio when it is left.
  useSectionSaver({
    dirty: mode === "application" && changed,
    valid: () =>
      headline.length <= 160 &&
      bio.length <= 2000 &&
      (file === null || acknowledgmentText === null || acknowledged),
    save,
  });

  const shownName = trimmed(name) ?? "Your name";
  const years = /^\d+$/.test(yearsExperience) ? Number(yearsExperience) : null;
  const href = facts.profileHref ?? "#profile-studio";
  const portrait = bitmap === null ? null : <PhotoCanvas bitmap={bitmap} />;
  // The attorney's own photo (a private preview while it waits for review).
  const ownPhoto = ready?.photo?.path ?? facts.photoUrl;
  const card = (
    <AttorneyCard
      entry={{
        attorneyId: facts.attorneyId,
        displayName: shownName,
        headline: trimmed(headline),
        yearsExperience: years,
        practiceAreas: facts.practiceAreas,
        availableNow: facts.availableNow,
        scheduledAvailability: facts.scheduledAvailability,
      }}
      jurisdictionName={facts.jurisdiction}
      profileHref={href}
      photoUrl={ownPhoto}
      details={facts.details}
      focus={facts.focus ?? null}
      interactive={false}
      portrait={portrait}
    />
  );
  const basicsDone = trimmed(headline) !== null && trimmed(bio) !== null;
  const photoState2 =
    file !== null
      ? "Chosen"
      : ready?.photo?.state === "published"
        ? "Approved"
        : ready?.photo?.state === "pending_review"
          ? "In review"
          : ready?.photo?.state === "rejected"
            ? "Not approved"
            : offered
              ? "To add"
              : "Not offered";
  const detailsProblem = detailsProblemText(detailsState);
  const photoProblem = fileProblem ?? photoProblemText(photoState);

  return (
    <div className="rz rz-pstudio" id="profile-studio">
      <section className="rz-pstudio__edit" aria-label="Profile editor">
        <div className="rz-pstudio__head">
          <span className={facts.listed ? "pill ok" : "pill muted"}>
            <i aria-hidden="true"></i>
            {facts.listed ? "Live" : "Not shown to clients yet"}
          </span>
          {changed ? (
            <span className="xs subtle" role="status">
              Unsaved changes
            </span>
          ) : null}
          <span className="grow"></span>
          {mode === "public" ? (
            <>
              {changed ? (
                <Button variant="tertiary" type="button" onClick={discard}>
                  Discard
                </Button>
              ) : null}
              <Button
                variant="primary"
                type="button"
                disabled={!changed || saving}
                onClick={() => {
                  void save();
                }}
              >
                {saving ? "Saving…" : "Save changes"}
              </Button>
            </>
          ) : null}
        </div>
        <div
          className="seg rz-pstudio__tabs"
          role="tablist"
          aria-label="Profile"
        >
          {STUDIO_TABS.map((value) => (
            <button
              type="button"
              role="tab"
              key={value}
              id={`studio-tab-${value}`}
              aria-selected={tab === value}
              aria-controls={`studio-panel-${value}`}
              className={tab === value ? "on" : undefined}
              onClick={() => setTab(value)}
            >
              {TAB_LABELS[value]}
              <span className="rz-pstudio__chip">
                {value === "basics"
                  ? basicsDone
                    ? "Done"
                    : "To add"
                  : value === "practice"
                    ? `${facts.practiceAreas.length}`
                    : photoState2}
              </span>
            </button>
          ))}
        </div>
        {detailsProblem === null ? null : (
          <Alert tone="error" title="Not saved" role="alert">
            {detailsProblem}
          </Alert>
        )}
        {mode === "public" && detailsState.status === "saved" && !changed ? (
          <p className="xs subtle" role="status">
            Saved.
          </p>
        ) : null}
        <div
          className="rz-pstudio__panel"
          role="tabpanel"
          id={`studio-panel-${tab}`}
          aria-labelledby={`studio-tab-${tab}`}
        >
          {tab === "basics" ? (
            <>
              {nameEditable ? (
                <TextField
                  id="studio-name"
                  label="Name shown to clients"
                  hint="Usually your full professional name."
                  value={name}
                  onChange={(event) => setName(event.currentTarget.value)}
                  maxLength={120}
                  autoComplete="name"
                />
              ) : (
                <div className="rz-pstudio__fixed">
                  <span className="xs subtle">Name and experience</span>
                  <span className="sm">
                    {`${displayName || "Name not added yet"}${
                      years === null
                        ? ""
                        : ` · ${years} ${years === 1 ? "year" : "years"} in practice`
                    }`}
                  </span>
                  {personalHref === null ? (
                    <span className="xs subtle">
                      Kept as submitted while Rosuno reviews your application.
                    </span>
                  ) : (
                    <AppLink
                      className="link xs"
                      href={personalHref}
                      data-section-link=""
                    >
                      Change in Personal information
                    </AppLink>
                  )}
                </div>
              )}
              <TextField
                id="studio-headline"
                label="Professional headline"
                hint={`One line on how you help clients · ${headline.length} / 160`}
                value={headline}
                onChange={(event) => setHeadline(event.currentTarget.value)}
                maxLength={160}
                disabled={!detailsEditable}
              />
              <TextAreaField
                id="studio-bio"
                label="Biography"
                hint={`Plain language helps clients. Avoid promising outcomes · ${bio.length} / 2000`}
                value={bio}
                onChange={(event) => setBio(event.currentTarget.value)}
                maxLength={2000}
                rows={8}
                disabled={!detailsEditable}
              />
            </>
          ) : null}
          {tab === "practice" ? (
            <>
              {facts.focus === undefined || facts.focus.length === 0 ? (
                <p className="sm muted">
                  {facts.practiceAreas.length === 0
                    ? "No practice area chosen yet."
                    : facts.practiceAreas.join(", ")}
                </p>
              ) : (
                <ul className="rz-pstudio__areas">
                  {facts.focus.map((area) => (
                    <li key={area.practiceArea}>
                      <span className="sm l-fw600">{area.practiceArea}</span>
                      {area.specializations.length === 0 ? null : (
                        <span className="xs muted">
                          {area.specializations.join(" · ")}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <p className="xs subtle">
                Rosuno approves each practice area separately. An approval lets
                you offer an area on Rosuno; it isn&apos;t a licence or a
                specialist certification.
              </p>
              <AppLink
                className="link sm"
                href={practiceHref}
                data-section-link=""
              >
                {mode === "application"
                  ? "Change your practice areas"
                  : "Manage practice areas"}
              </AppLink>
            </>
          ) : null}
          {tab === "photo" ? (
            ready === null ? (
              <p className="sm muted">
                {photo.status === "unavailable"
                  ? "Your profile photo can't be read right now."
                  : "Profile photos aren't available for this account."}
              </p>
            ) : !offered ? (
              <p className="sm muted">
                Profile photos aren&apos;t available on Rosuno yet. Your profile
                shows your initials.
              </p>
            ) : (
              <div className="rz-pstudio__photo">
                <div className="rz-pstudio__thumb rz-portrait">
                  {portrait ?? (
                    <AttorneyPortrait name={shownName} photoUrl={ownPhoto} />
                  )}
                </div>
                <div className="rz-pstudio__photoside">
                  <p className="xs muted">
                    {file !== null
                      ? "Only you can see this preview. It's sent when you save."
                      : ready.photo?.state === "pending_review"
                        ? "Waiting for Rosuno review: only you and Rosuno can see it."
                        : ready.photo?.state === "rejected"
                          ? "Rosuno didn't approve this photo. Choose another."
                          : ready.photo?.state === "published"
                            ? "Approved: shown on your card and profile when you're live."
                            : "A clear, recent head-and-shoulders photo works best."}
                  </p>
                  <label className="btn btn-line btn-sm rz-pstudio__pick">
                    {ready.photo === null && file === null
                      ? "Choose a photo"
                      : "Choose another photo"}
                    <input
                      ref={fileInput}
                      className="rz-pstudio__file"
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(event) => {
                        void choose(event.currentTarget.files?.[0] ?? null);
                      }}
                    />
                  </label>
                  <p className="xs subtle">
                    PNG, JPEG or WebP, at most 900 KB, at least 128 pixels wide
                    and tall. Details stored in the file (such as location) are
                    removed.
                  </p>
                  {file === null ||
                  acknowledgmentText === null ? null : uploadBlocked ? (
                    <p className="xs rz-pstudio__blocked" role="note">
                      Not available yet: the statement that goes with a photo
                      isn&apos;t final.
                    </p>
                  ) : (
                    <Choice
                      type="checkbox"
                      checked={acknowledged}
                      onChange={(event) =>
                        setAcknowledged(event.currentTarget.checked)
                      }
                      label={
                        <>
                          {acknowledgmentLabel}
                          {acknowledgmentLabel !== acknowledgmentText ? (
                            <>
                              {" "}
                              <TestMarker>Staging test</TestMarker>
                            </>
                          ) : null}
                        </>
                      }
                    />
                  )}
                  {ready.photo === null || file !== null ? null : (
                    <form action={removeAction}>
                      <input type="hidden" name="intent" value="remove" />
                      <FormSubmit
                        className="link xs rz-pstudio__remove"
                        disabled={removing}
                      >
                        Remove photo
                      </FormSubmit>
                    </form>
                  )}
                  {photoProblem === null ? null : (
                    <p className="err xs" role="alert">
                      {photoProblem}
                    </p>
                  )}
                  {removeState.status === "saved" ? (
                    <p className="xs subtle" role="status">
                      Photo removed.
                    </p>
                  ) : null}
                </div>
              </div>
            )
          ) : null}
        </div>
        {mode === "application" ? (
          <p className="xs subtle rz-pstudio__note">
            Saved when you continue. Clients see your profile only once
            you&apos;re approved and go live.
          </p>
        ) : null}
      </section>
      <section className="rz-pstudio__prev" aria-label="Client preview">
        <div className="rz-pstudio__bar">
          <span className="xs subtle">Preview</span>
          <div className="seg w-segsm" role="group" aria-label="Preview">
            {PREVIEWS.map(([value, label]) => (
              <button
                type="button"
                key={value}
                className={preview === value ? "on" : undefined}
                aria-pressed={preview === value}
                onClick={() => setPreview(value)}
              >
                {label}
              </button>
            ))}
          </div>
          {facts.listed && facts.profileHref !== null ? (
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              onClick={() =>
                window.open(
                  facts.profileHref ?? "",
                  "rosuno-phone-preview",
                  "popup,width=390,height=844",
                )
              }
            >
              Open at phone size
            </button>
          ) : null}
        </div>
        <div className="rz-pstudio__stage" data-preview={preview}>
          {preview === "profile" ? (
            <div className="rz rz-pf-preview">
              <AttorneyProfile
                titleId="studio-preview-title"
                title={
                  <h3
                    className="h2 l-fs32-mt12 rz-pf-name"
                    id="studio-preview-title"
                  >
                    {shownName}
                  </h3>
                }
                content={{
                  name: shownName,
                  headline: trimmed(headline),
                  bio: trimmed(bio),
                  yearsExperience: years,
                  practiceAreas: facts.practiceAreas,
                  areaDetails: facts.areaDetails ?? [],
                  licensedIn: facts.licensedIn ?? [facts.jurisdiction],
                  availableNow: facts.availableNow,
                  nextOpening: facts.details?.nextWindowStart ?? null,
                  offers: facts.details?.offers ?? [],
                  photoUrl: ownPhoto,
                  reviews: null,
                }}
                booking={null}
                portrait={portrait}
              />
            </div>
          ) : preview === "home" ? (
            <div className="rz-pstudio__home">
              <div className="rz-slide">{card}</div>
            </div>
          ) : (
            <div className="rz-pstudio__card">{card}</div>
          )}
        </div>
      </section>
    </div>
  );
}
