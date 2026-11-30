// An attorney's portrait (DEV-001 pass 5, Feature 4).
//
// Presentation only, inside the caller's portrait area: the attorney's own
// profile photo when the caller has its same-origin address (the photo route,
// answered only for a photo the database lets the viewer see), else the
// attorney's initials. The image is decorative beside the attorney's name
// (empty alt) and loads lazily.

export function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter((part) => /^[\p{L}]/u.test(part))
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");
}

// Only an address of the photo route itself is ever used as a source.
const PHOTO_PATH =
  /^\/attorneys\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/photo\/[0-9a-f]{64}\.(?:png|jpg|webp)$/;

export function AttorneyPortrait({
  name,
  photoUrl,
}: {
  readonly name: string;
  readonly photoUrl: string | null;
}) {
  return photoUrl !== null && PHOTO_PATH.test(photoUrl) ? (
    <img
      className="rz-portrait__img"
      src={photoUrl}
      alt=""
      loading="lazy"
      decoding="async"
    />
  ) : (
    <span className="rz-portrait__initials" aria-hidden="true">
      {initialsOf(name)}
    </span>
  );
}
