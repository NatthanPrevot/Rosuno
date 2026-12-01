// The booking panel's lengths and types (DEV-001 release 6, pass 17b), for
// the server pages that hand them to the panel (BookingPanel is a client
// module; these are plain functions the server calls). Presentation only:
// the order is the reference's (lengths ascending; video, then audio), never
// a ranking of attorneys or offers.

export type PanelOfferShape = {
  readonly modality: string;
  readonly durationMinutes: number;
};

const isAudio = (modality: string) => /audio|phone/.test(modality);

// The panel's lengths: the jurisdiction's own (the platform's permitted
// lengths, ascending) with every offered one, ascending, each once.
export function panelLengthsOf(
  durations: readonly number[] | null,
  offers: readonly PanelOfferShape[],
): readonly number[] {
  return [
    ...new Set([
      ...(durations ?? []),
      ...offers.map((offer) => offer.durationMinutes),
    ]),
  ].sort((a, b) => a - b);
}

// The panel's types in the reference's order (video, then audio, then any
// other type by its code), each once: the jurisdiction's own with every
// offered one.
export function panelTypesOf(
  modalities: readonly string[] | null,
  offers: readonly PanelOfferShape[],
): readonly string[] {
  const rank = (code: string) =>
    /video/.test(code) ? 0 : isAudio(code) ? 1 : 2;
  return [
    ...new Set([...(modalities ?? []), ...offers.map((o) => o.modality)]),
  ].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}
