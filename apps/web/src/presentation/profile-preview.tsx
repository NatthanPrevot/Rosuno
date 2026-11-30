// The public profile page as a client would see it, in the owner's UI/UX
// design's profile preview (Attorney.dc.html, the Public profile editor's
// "Profile" preview: pv-full, its hero and its booking box) (DEV-001
// release 4).
//
// Presentation only, for the attorney's own profile editor: every value is
// the caller's, and only what the public profile shows is accepted (the
// name, headline, biography and years the attorney is editing, the
// jurisdiction the profile is listed in, the practice areas approved there,
// the published photo, availability and the public offers, each as the
// public reads answer them). The booking box is a preview, never a control.

import type { AttorneyCardDetails } from "./attorney-card.tsx";
import { lengthChips } from "./attorney-card.tsx";
import { AttorneyPortrait } from "./attorney-portrait.tsx";
import { AVAILABLE_NOW } from "./discovery-labels.ts";

export type ProfilePreviewProps = {
  readonly name: string;
  readonly headline: string | null;
  readonly bio: string | null;
  readonly yearsExperience: number | null;
  readonly jurisdiction: string;
  readonly practiceAreas: readonly string[];
  readonly photoUrl: string | null;
  readonly availableNow: boolean;
  readonly details: AttorneyCardDetails | null;
};

export function ProfilePagePreview({
  name,
  headline,
  bio,
  yearsExperience,
  jurisdiction,
  practiceAreas,
  photoUrl,
  availableNow,
  details,
}: ProfilePreviewProps) {
  const chips = lengthChips(details);
  return (
    <article className="pv-full" aria-label="Public profile preview">
      <div className="pv-hero">
        <div className="pv-ph rz-portrait">
          <AttorneyPortrait name={name} photoUrl={photoUrl} />
        </div>
        <div className="col rz-pv-main">
          <span className="row wrap rz-pv-pills">
            <span className="pill ok">
              <i aria-hidden="true"></i>
              {`Licensed in ${jurisdiction}`}
            </span>
            {availableNow ? (
              <span className="pill live">
                <i aria-hidden="true"></i>
                {AVAILABLE_NOW}
              </span>
            ) : null}
          </span>
          <h3 className="disp rz-pv-name">{name}</h3>
          {headline === null ? null : (
            <p className="md rz-pv-head">{headline}</p>
          )}
          {practiceAreas.length === 0 ? null : (
            <p className="sm muted rz-pv-areas">{practiceAreas.join(" · ")}</p>
          )}
          {yearsExperience === null ? null : (
            <p className="sm rz-pv-years">
              <span className="subtle">Experience</span>
              {` · ${
                yearsExperience === 1 ? "1 year" : `${yearsExperience} years`
              } in practice`}
            </p>
          )}
        </div>
      </div>
      <div className="pv-body">
        <div className="col rz-pv-about">
          <p className="lbl">About</p>
          <p className="pv-bio">
            {bio === null ? (
              <span className="subtle">
                Your biography appears here once you add it.
              </span>
            ) : (
              bio
            )}
          </p>
        </div>
        <aside className="pv-book">
          <p className="b">Book a consultation</p>
          {chips.length === 0 ? (
            <p className="xs subtle">
              Consultation options appear here once you set them.
            </p>
          ) : (
            chips.map((chip) => (
              <div className="pv-opt" key={chip.key}>
                <span>{chip.label}</span>
                <b className="num">{chip.price}</b>
              </div>
            ))
          )}
          <span className="btn btn-ink rz-pv-cta" aria-disabled="true">
            Request a time
          </span>
          <p className="xs subtle rz-pv-only">Preview only — not clickable</p>
        </aside>
      </div>
    </article>
  );
}
