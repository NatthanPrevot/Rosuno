// Illustrative imagery of the owner's UI/UX design (DEV-001 visual
// reconciliation; build_p8 Home.dc.html sections 1, 3 and 4).
//
// The design draws its marketing surfaces with illustrative sample images
// (the package's thirteen /_blob images; P1 component architecture L44 and
// decision R-1: illustrative samples until real, consented images exist).
// Seven of them are self-hosted here, byte for byte, under
// public/images/illustrations/ and used only on illustrative surfaces: the
// Home hero (a stylesheet background, so a published studio image still
// replaces it), the two ways to consult and the how-it-works steps. They
// never represent a marketplace participant: no attorney card, profile or
// consultation party shows one (those keep initials), and no illustration
// carries an attorney's name, a rating, a review count, a price or any
// other figure presented as a real listing. The example calendar is the
// current month drawn as an example (fixed weekdays and times), labelled
// as an example, and starts nothing.
//
// Static presentation only: no state, no data, no inline style. Decorative
// copies have an empty alt; a composite that carries meaning is labelled
// once.

export const ILLUSTRATION_IMAGES = Object.freeze({
  heroConsultation: "/images/illustrations/home-hero-video-consultation.jpg",
  attorneyCall: "/images/illustrations/attorney-video-call.jpg",
  clientSelfView: "/images/illustrations/client-video-self-view.jpg",
  portrait1: "/images/illustrations/portrait-1.jpg",
  portrait2: "/images/illustrations/portrait-2.jpg",
  portrait3: "/images/illustrations/portrait-3.jpg",
  portrait4: "/images/illustrations/portrait-4.jpg",
} as const);

// The intrinsic sizes of the self-hosted files (so the browser reserves
// their space before they load).
const SIZE = Object.freeze({
  wide: { width: 1280, height: 800 },
  small: { width: 480, height: 320 },
  portrait: { width: 880, height: 1100 },
} as const);

// The hero image's description: the hero shows the image as the figure's
// background (the studio's hero image control replaces that background), so
// the description is a labelled element of its own, rendered only while the
// designed image is the one shown.
export const HERO_IMAGE_DESCRIPTION =
  "A client in a video consultation from home";

export function HeroImageDescription() {
  return (
    <span
      className="rz-hero-figure__image"
      role="img"
      aria-label={HERO_IMAGE_DESCRIPTION}
    />
  );
}

function LockIcon({ size }: { readonly size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

// Two ways to consult, Talk now: a consultation in the browser (an
// illustration; the person in the call is not a listed attorney).
export function TalkNowIllustration() {
  return (
    <div className="panel l-mtauto-h408-dflex-fdcolumn-p14-14-7c8ff2">
      <div className="row l-g10-p0-2-12" aria-hidden="true">
        <img
          className="l-w32-h32-r8-ofcover"
          src={ILLUSTRATION_IMAGES.portrait1}
          alt=""
          width={SIZE.portrait.width}
          height={SIZE.portrait.height}
          loading="lazy"
          decoding="async"
        />
        <span className="stack l-f1-g0">
          <span className="sm l-fw600">Your attorney</span>
          <span className="xs subtle">Landlord &amp; tenant · 30 min</span>
        </span>
        <span className="row xs num l-g7-h26-p0-9-r7-bgpaper-fw600">
          <span className="dot" />
          12:41
        </span>
      </div>
      <div className="l-posrelative-f1-r12-ovhidden-bg26272b">
        <img
          className="l-w100pc-h100pc-ofcover"
          src={ILLUSTRATION_IMAGES.attorneyCall}
          alt="An attorney on a video consultation"
          width={SIZE.wide.width}
          height={SIZE.wide.height}
          loading="lazy"
          decoding="async"
        />
        <span className="status l-l12-t12-boauto-h26-fs12-fw500-cink-2-g6">
          <LockIcon size={12} />
          Private · not recorded
        </span>
        <img
          className="l-posabsolute-rt12-bo12-w112-h76-ofc-d733e9"
          src={ILLUSTRATION_IMAGES.clientSelfView}
          alt=""
          width={SIZE.small.width}
          height={SIZE.small.height}
          loading="lazy"
          decoding="async"
        />
      </div>
      <div className="row l-jccenter-g8-p12-0-14" aria-hidden="true">
        <span className="btn btn-line btn-sm l-w38-p0">
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
          </svg>
        </span>
        <span className="btn btn-line btn-sm l-w38-p0">
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="3" y="6" width="13" height="12" rx="2.5" />
            <path d="m16 10 5-3v10l-5-3" />
          </svg>
        </span>
        <span className="btn btn-sm l-bgb42318-bcb42318-cfff-p0-16">Leave</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The example calendar (Two ways to consult, Schedule)
// ---------------------------------------------------------------------------

export type ExampleDay = {
  readonly day: number;
  readonly open: boolean;
  readonly today: boolean;
  readonly selected: boolean;
};

export type ExampleCalendar = {
  readonly monthLabel: string;
  // Empty cells before the first day (the week starts on Sunday).
  readonly lead: number;
  readonly days: readonly ExampleDay[];
  readonly selectedLabel: string;
};

export const EXAMPLE_WEEKDAYS = Object.freeze([
  "S",
  "M",
  "T",
  "W",
  "T",
  "F",
  "S",
]);
export const EXAMPLE_TIMES = Object.freeze([
  "9:00 AM",
  "10:30 AM",
  "11:30 AM",
  "1:30 PM",
  "3:00 PM",
]);
export const EXAMPLE_LENGTHS = Object.freeze(["30 min", "60 min"]);

const OPEN_WEEKDAYS: readonly number[] = [2, 4];
const MAX_OPEN_DAYS = 5;
const MIN_OPEN_DAYS = 3;

function openDaysOf(
  year: number,
  month: number,
  from: number,
): readonly number[] {
  const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const open: number[] = [];
  for (let day = from; day <= length && open.length < MAX_OPEN_DAYS; day++) {
    if (
      OPEN_WEEKDAYS.includes(new Date(Date.UTC(year, month, day)).getUTCDay())
    ) {
      open.push(day);
    }
  }
  return open;
}

// The design's example (its sample attorney's calendar): open Tuesdays and
// Thursdays from the week after today, at most five, the first one chosen.
// Drawn for the current month (UTC), or for the next one when fewer than
// three such days are left in this one. Pure and deterministic for a date.
export function exampleCalendar(now: Date): ExampleCalendar {
  let year = now.getUTCFullYear();
  let month = now.getUTCMonth();
  let today: number | null = now.getUTCDate();
  let open = openDaysOf(year, month, today + 4);
  if (open.length < MIN_OPEN_DAYS) {
    month += 1;
    if (month === 12) {
      month = 0;
      year += 1;
    }
    today = null;
    open = openDaysOf(year, month, 1);
  }
  const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const selected = open[0];
  const first = new Date(Date.UTC(year, month, 1));
  const chosen = new Date(Date.UTC(year, month, selected));
  return Object.freeze({
    monthLabel: new Intl.DateTimeFormat("en-US", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(first),
    lead: first.getUTCDay(),
    days: Object.freeze(
      Array.from({ length }, (_, index) => {
        const day = index + 1;
        return Object.freeze({
          day,
          open: open.includes(day),
          today: day === today,
          selected: day === selected,
        });
      }),
    ),
    selectedLabel: `${new Intl.DateTimeFormat("en-US", {
      weekday: "long",
      timeZone: "UTC",
    }).format(chosen)}, ${new Intl.DateTimeFormat("en-US", {
      month: "short",
      timeZone: "UTC",
    }).format(chosen)} ${selected}`,
  });
}

function dayClass(day: ExampleDay): string {
  return [
    "d",
    ...(day.open ? ["av"] : []),
    ...(day.today ? ["today"] : []),
    ...(day.selected ? ["sel"] : []),
  ].join(" ");
}

// Two ways to consult, Schedule: an example of an attorney's calendar
// (labelled as an example; choosing nothing here starts a booking).
export function ScheduleIllustration({
  calendar,
}: {
  readonly calendar: ExampleCalendar;
}) {
  return (
    <div className="panel l-mtauto-h408-dflex-fdcolumn-p14-18-1f10ae">
      <div
        className="rz-example"
        role="img"
        aria-label={`An example of an attorney’s calendar: open times on ${calendar.selectedLabel}.`}
      >
        <div className="row l-g10-p0-0-12-bb1-solid-line">
          <img
            className="l-w32-h32-r8-ofcover"
            src={ILLUSTRATION_IMAGES.portrait4}
            alt=""
            width={SIZE.portrait.width}
            height={SIZE.portrait.height}
            loading="lazy"
            decoding="async"
          />
          <span className="stack l-f1-g0">
            <span className="sm l-fw600">Example attorney</span>
            <span className="xs subtle">
              Probate &amp; estates · Video or audio
            </span>
          </span>
          <span className="tag sample">Example</span>
          <span className="seg l-p2">
            {EXAMPLE_LENGTHS.map((length, index) => (
              <span
                className={
                  index === EXAMPLE_LENGTHS.length - 1
                    ? "on l-h28-fs12_5-p0-10"
                    : "l-h28-fs12_5-p0-10"
                }
                key={length}
              >
                {length}
              </span>
            ))}
          </span>
        </div>
        <div className="l-dgrid-colsauto-mm0-1fr-g28-pt14-f1">
          <div>
            <div className="row between l-mb8">
              <span className="sm l-fw600">{calendar.monthLabel}</span>
            </div>
            <div className="cal">
              {EXAMPLE_WEEKDAYS.map((weekday, index) => (
                <span className="wd" key={`w${index}`}>
                  {weekday}
                </span>
              ))}
              {Array.from({ length: calendar.lead }, (_, index) => (
                <span key={`l${index}`} />
              ))}
              {calendar.days.map((day) => (
                <span className={dayClass(day)} key={day.day}>
                  {day.day}
                </span>
              ))}
            </div>
          </div>
          <div className="stack l-bl1-solid-line-pl22-minw0">
            <span className="sm l-fw600-mb8-lh28">
              {calendar.selectedLabel}
            </span>
            <div className="stack l-g5">
              {EXAMPLE_TIMES.map((time) => (
                <span className="slot" key={time}>
                  {time}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
      <div className="row l-g8-p11-0-13-mt10-bt1-solid-line">
        <svg
          className="l-csubtle"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
        <span className="xs subtle">
          An example of an attorney’s calendar. Real times are held while the
          attorney reviews, and confirmed only if they accept.
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// How it works: the four step visuals (decorative; the steps' own titles
// and text say what each shows)
// ---------------------------------------------------------------------------

export type StepNumber = 1 | 2 | 3 | 4;

function DescribeVisual() {
  return (
    <div className="stack l-w236-g10-aiflex-start">
      <div className="row l-w100pc-g9-h42-p0-12-r10-sh0-0-0-1-dc58f9">
        <svg
          className="l-csubtle"
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <span className="sm l-wsnowrap">landlord kept my deposit</span>
        <span className="l-w1_5-h16-bgink" />
      </div>
      <span className="opt-chip sug l-h28-fs12_5-p0-10">
        Landlord &amp; tenant
      </span>
    </div>
  );
}

function ChooseVisual() {
  return (
    <div className="row l-g0-aiflex-end">
      <img
        className="l-w64-h80-ofcover-r10-tfrotate-6deg-dcac48"
        src={ILLUSTRATION_IMAGES.portrait2}
        alt=""
        width={SIZE.portrait.width}
        height={SIZE.portrait.height}
        loading="lazy"
        decoding="async"
      />
      <span className="stack l-posrelative-z1-aicenter-g8">
        <img
          className="l-w84-h105-ofcover-r12-sh0-0-0-3-fff-d52070"
          src={ILLUSTRATION_IMAGES.portrait1}
          alt=""
          width={SIZE.portrait.width}
          height={SIZE.portrait.height}
          loading="lazy"
          decoding="async"
        />
      </span>
      <img
        className="l-w64-h80-ofcover-r10-tfrotate-6deg-b72ea1"
        src={ILLUSTRATION_IMAGES.portrait3}
        alt=""
        width={SIZE.portrait.width}
        height={SIZE.portrait.height}
        loading="lazy"
        decoding="async"
      />
    </div>
  );
}

function RequestVisual() {
  return (
    <div className="stack l-w236-g10">
      <div className="row l-g10-p12-14-r12-sh0-0-0-1-line-2-e1">
        <span className="l-w30-h30-r50pc-dgrid-picenter-bgpaper">
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </svg>
        </span>
        <span className="stack l-g0">
          <span className="sm l-fw600">Request sent</span>
          <span className="xs subtle">Waiting for the attorney</span>
        </span>
      </div>
      <div className="l-dgrid-colsrp3-1fr-g5-p0-2">
        <span className="l-h4-r2-bgink" />
        <span className="l-h4-r2-bgink" />
        <span className="l-h4-r2-bgline-2" />
      </div>
    </div>
  );
}

function MeetVisual() {
  return (
    <div className="l-posrelative-w236-h140-r12-ovhidden-d9f363">
      <img
        className="l-w100pc-h100pc-ofcover"
        src={ILLUSTRATION_IMAGES.attorneyCall}
        alt=""
        width={SIZE.wide.width}
        height={SIZE.wide.height}
        loading="lazy"
        decoding="async"
      />
      <img
        className="l-posabsolute-rt8-t8-w56-h38-r6-ofco-6e5bff"
        src={ILLUSTRATION_IMAGES.clientSelfView}
        alt=""
        width={SIZE.small.width}
        height={SIZE.small.height}
        loading="lazy"
        decoding="async"
      />
    </div>
  );
}

export function StepIllustration({ step }: { readonly step: StepNumber }) {
  return (
    <div
      className="panel l-h200-dgrid-picenter-sh0-0-0-1-line-e1"
      aria-hidden="true"
    >
      {step === 1 ? (
        <DescribeVisual />
      ) : step === 2 ? (
        <ChooseVisual />
      ) : step === 3 ? (
        <RequestVisual />
      ) : (
        <MeetVisual />
      )}
    </div>
  );
}
