// Reviewing and requesting a consultation (MVP-001 S6; MBS sections 11 and
// 18.6).
//
// Rendered on the server for every request. The only request values read are
// the page's own query values (the Referral, the chosen option and, for a
// scheduled Request, the chosen start time), which the consultation request
// use case checks on the server; a malformed or unknown Referral, and another
// client's, is not found. The verified client sees the attorney and the path
// they chose, and the database's own quote for a complete choice. Confirming
// posts to the request action, and the database decides everything again.
// MVP-001 S6 PS-A3: the options are the attorney's current offers the
// database prices now, and the confirmation offers the optional message with
// the maximum the database reports (or says that no message can be added).
// Times are shown in the viewer's zone (UTC before the browser names it,
// with the zone's name once it does); the server decides every expiry.
// Nothing here ranks or recommends an attorney, and nothing shows a price
// the database did not derive.
//
// DEV-001 release 6 (pass 17b; Request.dc.html 20-96; the owner's directive
// and decision register row 39: "ensure the exact selected date, time,
// duration, consultation type and applicable pricing remain consistent
// throughout the entire booking journey. Never silently substitute another
// appointment. If availability changes, clearly notify the client and
// require a new selection"): the Review is the reference's summary of
// exactly the choice made on the profile's booking panel (the attorney with
// the portrait and "Licensed in", the request, length, type and time, each
// as chosen, "Edit" back to the panel with the same choice), "Your legal
// matter", the message, and the price with Send. Nothing is chosen here any
// more: on load the server checks exactly that start (still bookable for
// that attorney by request creation's own rules; hosted E2E r119 D1: the
// old list of the first 20 start times is gone) and that the listed price
// shown is still the price; a change is said plainly ("This time is no
// longer available", "The price for this consultation changed from $X to
// $Y") with the panel to choose again, and nothing is ever replaced. The
// Send action checks both again before the database decides.
//
// Two forms of the page: the Review of one of the client's own Referrals
// (referral=..., the selection recorded with its legal matter), and the
// Review of a choice whose legal matter is not yet chosen (the selection's
// own values, from the booking continuation), where "Your legal matter" lets
// the client choose one of their open matters (recording the selection) or
// start one.
//
// DEV-001 release 6 (pass 18b; the owner's directive: "Do not send clients
// into a separate legal-matter dashboard merely because a consultation
// requires intake information"): starting one happens right here. With no
// open legal matter, "Your legal matter" asks the current published
// question set inline (a draft the client started is resumed, the booking's
// practice area and state filled in); with open ones, the client picks one
// or starts a new one in the same place. Saving it records the selection
// and opens the Review of that Referral with exactly the same choice, where
// the database's quote, the message and Send are. Opened without any
// selection, the page sends the client to the directory.

import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { resolvePublicPhotoPaths } from "../../../../src/application/attorney-photo.ts";
import {
  panelPathOf,
  resolveBookingReview,
  reviewSelectionPathOf,
} from "../../../../src/application/booking-review.ts";
import {
  optionValueOf,
  resolveCounterpartZone,
  resolveDeadlinePreview,
  resolveReviewMatter,
  resolveReviewTiming,
  requestReviewQueryOf,
  resolveRequestReview,
  type ReviewNotice,
} from "../../../../src/application/consultation-request.ts";
import {
  bookingChoiceOf,
  resolveAttorneyProfile,
  selectionOf,
  type ProfileView,
  type PublicOffer,
} from "../../../../src/application/discovery.ts";
import {
  getShellView,
  type ShellView,
} from "../../../../src/application/shell.ts";
import {
  bookingChoiceFrom,
  bookingChoiceQuery,
  priceKeyOf,
  selectionFields,
  selectionFrom,
  slotKeyOf,
  type PriceSnapshot,
} from "../../../../src/application/sign-in-continuation.ts";
import { DISCOVERY_SOURCES } from "../../../../src/infrastructure/discovery/discovery-adapter.ts";
import { isPreProductionEnvironment } from "../../../../src/infrastructure/environment/environment-configuration.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../../src/infrastructure/identity/server-session-source.ts";
import { logRequestEvent } from "../../../../src/infrastructure/observability/request-log.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { REQUEST_SOURCES } from "../../../../src/infrastructure/requests/consultation-request-adapter.ts";
import { AttorneyPortrait } from "../../../../src/presentation/attorney-portrait.tsx";
import {
  panelLengthsOf,
  panelTypesOf,
} from "../../../../src/presentation/booking-options.ts";
import {
  BookingPanel,
  type PanelTab,
} from "../../../../src/presentation/booking-panel.tsx";
import { ModalityIcon } from "../../../../src/presentation/client-account.tsx";
import { firstNameOf } from "../../../../src/presentation/consultation-labels.ts";
import { DualZoneTime } from "../../../../src/presentation/dual-zone.tsx";
import { resolveVoiceMemo } from "../../../../src/application/voice-memo.ts";
import { VOICE_MEMO_SOURCES } from "../../../../src/infrastructure/resources/protected-resource-adapter.ts";
import { resolveIntakeDocuments } from "../../../../src/application/request-materials.ts";
import { CLIENT_MATERIAL_SOURCES } from "../../../../src/infrastructure/workspaces/request-materials-adapter.ts";
import { RequestDocuments } from "./materials-forms.tsx";
import { SavedMethodsNote } from "./saved-methods-note.tsx";
import { VOICE_MEMO_NOT_CONFIGURED } from "../../../../src/presentation/voice-memo-labels.ts";
import {
  VoiceMemoPlayer,
  VoiceMemoRecorder,
} from "../../intakes/[intake]/forms.tsx";
import { DEVELOPMENT_TEST_POLICY_NOTE } from "../../../../src/presentation/development-test-policy.ts";
import {
  Alert,
  AppLink,
  Text,
} from "../../../../src/presentation/design-system.tsx";
import {
  LocalTime,
  LocalZoneLabel,
} from "../../../../src/presentation/local-time.tsx";
import {
  ALREADY_REQUESTED,
  BOOKING_MATTER_INTRO,
  BOOKING_MATTER_RESUMED,
  durationText,
  MATTER_MISMATCH_TITLE,
  matterMatchesOnlyText,
  matterMismatchText,
  modalityText,
  moneyText,
  noticeText,
  NOT_REQUESTABLE,
  PRICING_NOT_AVAILABLE,
  QUOTE_NOTE,
  quoteStatusText,
  REQUEST_PATH_LABELS,
  responseWindowText,
  REVIEW_NOTE,
  SERVER_TIME_DECIDES_NOTE,
  validityText,
} from "../../../../src/presentation/request-labels.ts";
import { SitePage } from "../../../../src/presentation/site-chrome.tsx";
import { SelectionForm } from "../../../(public)/find-an-attorney/select/forms.tsx";
import { signOut } from "../../../sign-in/actions.ts";
import {
  BookingMatterForm,
  ConfirmRequestForm,
  RequestDraft,
  RequestMessageField,
} from "./forms.tsx";
import { StrokeIcon } from "../../../../src/presentation/stroke-icon.tsx";

export const metadata: Metadata = {
  title: "Request a consultation",
  robots: { index: false, follow: false },
};

type QueryValue = string | string[] | undefined;

type ReviewQuery = {
  readonly referral?: QueryValue;
  readonly option?: QueryValue;
  readonly slot?: QueryValue;
  readonly price?: QueryValue;
  // The profile's date (DEV-001 pass 10), kept with the choice.
  readonly day?: QueryValue;
  // DEV-001 release 6 (pass 17b): the Review's own chooser opened again.
  readonly edit?: QueryValue;
  // The selection's own values (the Review of a choice whose legal matter
  // is not yet chosen).
  readonly attorney?: QueryValue;
  readonly jurisdiction?: QueryValue;
  readonly practice_area?: QueryValue;
  readonly availability?: QueryValue;
  readonly page?: QueryValue;
  readonly path?: QueryValue;
  readonly modality?: QueryValue;
  readonly duration?: QueryValue;
  readonly max_price?: QueryValue;
};

// The page outside the review itself (sign-in, refusal, a request already
// made, one that cannot be made): the heading and one panel.
function RequestFrame({
  session,
  title,
  children,
}: {
  readonly session: ShellView["session"];
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <SitePage session={session} signOut={signOut}>
      <div className="wrap m4-rq l-pt32-pb88-mw1200">
        <h1 className="h2 l-fs38">{title}</h1>
        <section className="panel l-p24-26 l-mt20 rz-rq-panel">
          {children}
        </section>
      </div>
    </SitePage>
  );
}

const BACK_TO_ACCOUNT = (
  <AppLink className="link sm" href="/client">
    ← Back to your account
  </AppLink>
);

// The design's progress steps; this page is the review.
const STEPS = (
  <div className="stepper" aria-label="Progress">
    <span className="row done l-g8">
      <span className="sn">✓</span>
      Choose
    </span>
    <span className="ln" />
    <span className="row cur l-g8" aria-current="step">
      <span className="sn">2</span>
      Review
    </span>
    <span className="ln" />
    <span className="row l-g8">
      <span className="sn">3</span>
      Attorney responds
    </span>
    <span className="ln" />
    <span className="row l-g8">
      <span className="sn">4</span>
      Meet
    </span>
  </div>
);

// One fact of the attorney and consultation panel.
function Fact({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="stack l-g2">
      <span className="xs subtle">{label}</span>
      <span className="sm l-fw600">{children}</span>
    </div>
  );
}

// One price row of the design's price panel.
function PriceRow({
  label,
  muted = false,
  children,
}: {
  readonly label: string;
  readonly muted?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="row between l-g10">
      <span className={muted ? "sm muted" : "sm"}>{label}</span>
      <span className="sm num l-fw600">{children}</span>
    </div>
  );
}

function BackIcon() {
  return (
    <StrokeIcon
      size={15}
      strokeWidth="1.9"
      shapes={[{ d: "M19 12H5M11 6l-6 6 6 6" }]}
    />
  );
}

function AlertIcon() {
  return (
    <StrokeIcon
      size={16}
      strokeWidth="1.8"
      shapes={[{ cx: 12, cy: 12, r: 9 }, { d: "M12 8v5M12 16h.01" }]}
    />
  );
}

function PayStepIcon() {
  return (
    <StrokeIcon
      className="rz-rq-payicon"
      size={15}
      strokeWidth="1.8"
      shapes={[
        { x: 3, y: 6, width: 18, height: 13, rx: 2.5 },
        { d: "M3 10h18" },
      ]}
    />
  );
}

type ReadyProfile = Extract<ProfileView, { readonly status: "ready" }>;

// The attorney line of the summary: the portrait, the name, the practice
// area and where licensed (the reference's Request.dc.html 35-38).
function AttorneyLine({
  name,
  profile,
  photoUrl,
}: {
  readonly name: string;
  readonly profile: ReadyProfile | null;
  readonly photoUrl: string | null;
}) {
  const area = profile?.profile.practiceAreas[0] ?? null;
  const licensed = profile?.profile.jurisdictions.map((j) => j.name) ?? [];
  return (
    <div className="row l-g16-mt16">
      <span className="rz-rq-portrait rz-portrait">
        <AttorneyPortrait name={name} photoUrl={photoUrl} />
      </span>
      <div className="stack l-g2">
        <span className="h4 l-fs18">{name}</span>
        {area === null && licensed.length === 0 ? null : (
          <span className="sm muted">
            {[
              area,
              licensed.length === 0
                ? null
                : `Licensed in ${licensed.join(", ")}`,
            ]
              .filter((part) => part !== null)
              .join(" · ")}
          </span>
        )}
      </div>
    </div>
  );
}

// The four facts of the choice, each exactly as chosen.
function ChoiceFacts({
  path,
  durationMinutes,
  modality,
  slotStart,
  attorneyZone,
  attorneyFirst,
}: {
  readonly path: PanelTab;
  readonly durationMinutes: number | null;
  readonly modality: string | null;
  readonly slotStart: string | null;
  // DEV-001 release 6 staging fixes (P4, 4.6): the attorney's zone and first
  // name for the dual-zone line (null zone: the viewer's time alone).
  readonly attorneyZone: string | null;
  readonly attorneyFirst: string;
}) {
  return (
    <div className="m4-g4 l-dgrid-colsrp4-mm0-1fr-g16-mt20-pt1-94ceda">
      <Fact label="Request">
        {path === "instant" ? "Talk now" : "Scheduled"}
      </Fact>
      <Fact label="Length">
        {durationMinutes === null ? "Not chosen yet" : `${durationMinutes} min`}
      </Fact>
      <Fact label="Type">
        {modality === null ? (
          "Not chosen yet"
        ) : (
          <span className="cux-ty l-dflex">
            <ModalityIcon modality={modality} />
            <span>{modalityText(modality)}</span>
          </span>
        )}
      </Fact>
      <Fact label="When">
        {path === "instant" ? (
          "As soon as the attorney accepts"
        ) : slotStart === null ? (
          "Not chosen yet"
        ) : (
          <DualZoneTime
            at={slotStart}
            otherZone={attorneyZone}
            otherName={attorneyFirst}
            style="slot"
          />
        )}
      </Fact>
    </div>
  );
}

// The notice bar (the reference's `.pm-note[role=alert]`).
function NoticeBar({
  notice,
  actions,
}: {
  readonly notice: ReviewNotice;
  readonly actions: ReactNode;
}) {
  return (
    <div className="pm-note rz-rq-notice" role="alert">
      <AlertIcon />
      <span className="l-f1">{noticeText(notice)}</span>
      {actions}
    </div>
  );
}

// The Review's own chooser for one of the client's Referrals: the profile's
// booking panel on the Referral's path, opened with the choice kept.
function ReviewChooser({
  referralId,
  path,
  profile,
  attorneyId,
  jurisdictionId,
  initial,
}: {
  readonly referralId: string;
  readonly path: PanelTab;
  readonly profile: ReadyProfile;
  readonly attorneyId: string;
  readonly jurisdictionId: string;
  readonly initial: {
    readonly length: number | null;
    readonly type: string | null;
    readonly slot: string | null;
  };
}) {
  const offers = profile.offers;
  const talkNow =
    path === "instant" && profile.profile.availableNow && offers.length > 0;
  const schedule =
    path === "scheduled" && profile.nextStart !== null && offers.length > 0;
  return (
    <div className="pm2-r rz-rq-chooser" id="review-chooser">
      <BookingPanel
        name={profile.profile.displayName}
        attorneyId={attorneyId}
        jurisdictionId={jurisdictionId}
        offers={offers}
        lengths={panelLengthsOf(profile.options?.durations ?? null, offers)}
        types={panelTypesOf(profile.options?.modalities ?? null, offers)}
        talkNow={talkNow}
        schedule={schedule}
        nextOpening={profile.nextStart}
        attorneyZone={profile.profile.schedulingZone}
        initial={{
          tab: path,
          length: initial.length,
          type: initial.type,
          date: null,
          slot: initial.slot,
        }}
        continuation={{ kind: "review", referralId, path }}
        syncAddress={false}
      />
    </div>
  );
}

// DEV-001 (Request.dc.html "Documents", optional): documents of the booking,
// kept with the client's legal matter and shared with the attorney only after
// the attorney accepts the request.
async function RequestDocumentsSection({
  intakeId,
}: {
  readonly intakeId: string | null;
}) {
  const documents =
    intakeId === null
      ? null
      : await resolveIntakeDocuments(CLIENT_MATERIAL_SOURCES, intakeId);
  return (
    <div className="rz-rq-memo">
      <div className="row between">
        <span className="sm l-fw600">
          Documents <span className="opt-t">Optional</span>
        </span>
      </div>
      {documents === null || documents.status !== "ready" ? (
        <p className="xs subtle l-mt6">
          {documents === null
            ? "Choose your legal matter to add documents."
            : "Documents can’t be shown right now."}
        </p>
      ) : (
        <div className="l-mt8">
          <RequestDocuments
            intakeId={documents.intakeId}
            documents={documents.documents}
            open={documents.open}
            maximum={documents.limits.maxDocuments}
            maxBytes={documents.limits.maxBytes}
            editable={documents.editable}
          />
          <p className="xs subtle l-mt6">
            Your attorney can open your note, voice memo and documents only
            after accepting your request.
          </p>
        </div>
      )}
    </div>
  );
}

// DEV-001 (Request.dc.html "Voice memo", optional): recorded right in the
// review and kept with the client's legal matter (the same memo the matter
// page shows). Without a matter, with the recording not configured or closed,
// the section says so and nothing is offered.
async function RequestVoiceMemo({
  intakeId,
}: {
  readonly intakeId: string | null;
}) {
  const memo =
    intakeId === null
      ? null
      : await resolveVoiceMemo(VOICE_MEMO_SOURCES, intakeId);
  return (
    <div className="rz-rq-memo">
      <div className="row between">
        <span className="sm l-fw600">
          Voice memo <span className="opt-t">Optional</span>
        </span>
      </div>
      {memo === null || memo.status !== "ready" ? (
        <p className="xs subtle l-mt6">
          {memo === null
            ? "Choose your legal matter to add a voice memo."
            : "The voice memo can’t be shown right now."}
        </p>
      ) : (
        <div className="stack l-g10 l-mt8">
          {memo.memo === null ? null : (
            <>
              <p className="xs subtle">
                {memo.memo.durationSeconds === null
                  ? "Your voice memo is saved with your legal matter."
                  : `Your voice memo of ${memo.memo.durationSeconds} seconds is saved with your legal matter.`}
              </p>
              <VoiceMemoPlayer resourceId={memo.memo.resourceId} />
            </>
          )}
          {memo.recording.kind === "open" ? (
            <VoiceMemoRecorder
              intakeId={memo.intakeId}
              maxSeconds={memo.recording.maxSeconds}
              surface="request"
            />
          ) : null}
          {memo.recording.kind === "not-configured" ? (
            <p className="xs subtle">{VOICE_MEMO_NOT_CONFIGURED}</p>
          ) : null}
        </div>
      )}
    </div>
  );
}

export default async function RequestReviewPage({
  searchParams,
}: {
  readonly searchParams: Promise<ReviewQuery>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const values = await searchParams;
  const query = requestReviewQueryOf(values);
  if (query.referralId === null) {
    if (values.referral !== undefined) {
      notFound();
    }
    // DEV-001 (journey fixes, D1/L5): opened without a selection (the old
    // "Help me find an attorney" address). DEV-001 release 6 (pass 18b; the
    // owner's directive: booking never detours through the Legal matters
    // area): the start of a booking is the directory, where an attorney is
    // chosen.
    if (values.attorney === undefined) {
      redirect("/find-an-attorney");
    }
    return <ChoiceReview session={shell.session} values={values} />;
  }
  const view = await resolveRequestReview(REQUEST_SOURCES, query);
  if (view.status === "not-found") {
    notFound();
  }
  if (view.status === "sign-in-required") {
    return (
      <RequestFrame session={shell.session} title="Sign in to continue">
        <Text>Sign in to your client account to request a consultation.</Text>
        <AppLink
          className="btn btn-ink rz-rq-start"
          href="/sign-in?continuation=%2Fclient%2Frequests%2Fnew"
        >
          Sign in
        </AppLink>
      </RequestFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <RequestFrame session={shell.session} title="Request unavailable">
        <Alert tone="error" title="Not available for this account" role="alert">
          Requesting a consultation is available to signed-in client accounts.
        </Alert>
      </RequestFrame>
    );
  }
  if (view.status === "requested") {
    return (
      <RequestFrame session={shell.session} title="Already requested">
        <Text>{ALREADY_REQUESTED}</Text>
        <AppLink className="btn btn-ink rz-rq-start" href={view.requestHref}>
          View your request
        </AppLink>
        {BACK_TO_ACCOUNT}
      </RequestFrame>
    );
  }
  if (view.status === "not-requestable") {
    return (
      <RequestFrame session={shell.session} title="Request unavailable">
        <Text>{NOT_REQUESTABLE}</Text>
        {BACK_TO_ACCOUNT}
      </RequestFrame>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "consultation_request.view_unavailable", {
      route: "/client/requests/new",
      outcome: view.status,
    });
    return (
      <RequestFrame session={shell.session} title="Request unavailable">
        <Alert tone="error" title="Something went wrong" role="alert">
          This request could not be shown right now. Please try again later.
        </Alert>
        {BACK_TO_ACCOUNT}
      </RequestFrame>
    );
  }
  // DEV-001 pass 3 (C-REQ-3): the client's own legal matter for this
  // Referral (the review is shown without it when it cannot be read); DEV-001
  // release 6: the attorney's public profile and photo for the summary and
  // the chooser.
  // DEV-001 release 6 (pass 18b): the response window a Request made now
  // would get, from the scheduling policy (null: the marked placeholder);
  // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 5): with the
  // unpaid reservation and the scheduled pre-slot interval.
  // DEV-001 release 6 staging fixes (P4, Model S): the latest deadline a
  // Request sent now for the chosen start can get (null: not configured).
  // DEV-001 release 6 staging fixes (P4, 4.6): the attorney's zone for the
  // dual-zone line (null: the viewer's time alone).
  const [matter, profileView, photos, timing, preview, attorneyZone] =
    await Promise.all([
      resolveReviewMatter(REQUEST_SOURCES, view.referralId),
      view.booking === null
        ? Promise.resolve(null)
        : resolveAttorneyProfile(
            DISCOVERY_SOURCES,
            view.booking.attorneyId,
            view.booking.jurisdictionId,
          ),
      view.booking === null
        ? Promise.resolve(new Map<string, string>())
        : resolvePublicPhotoPaths(ATTORNEY_PHOTO_SOURCES, [
            view.booking.attorneyId,
          ]),
      resolveReviewTiming(REQUEST_SOURCES, view.referralId, view.path),
      view.path === "scheduled" && view.slotStart !== null
        ? resolveDeadlinePreview(
            REQUEST_SOURCES,
            view.referralId,
            view.slotStart,
          )
        : Promise.resolve(null),
      view.path === "scheduled" && view.slotStart !== null
        ? resolveCounterpartZone(REQUEST_SOURCES, {
            referralId: view.referralId,
          })
        : Promise.resolve(null),
    ]);
  const modelSLatest =
    preview?.outcome === "offered" ? (preview.latest ?? null) : null;
  const responseWindow = timing?.responseWindowSeconds ?? null;
  const reservation = timing?.reservationSeconds ?? null;
  // The latest the scheduled attorney's window can end: the chosen start
  // less the pre-slot interval (the database also bounds it by the window,
  // the Hold window and the quote).
  const respondByLatest =
    view.path === "scheduled" &&
    view.slotStart !== null &&
    timing !== null &&
    timing.preSlotSeconds !== null &&
    Number.isFinite(Date.parse(view.slotStart))
      ? new Date(
          Date.parse(view.slotStart) - timing.preSlotSeconds * 1000,
        ).toISOString()
      : null;
  // A Talk Now request lives only for its payment window plus the attorney's
  // response window; the quote's validity is a ceiling set above every
  // path's deadlines, so the price is shown held for the shorter, true
  // duration (never longer than the quote's validity).
  // A scheduled request is likewise held no longer than its payment window
  // plus the attorney's response window, and never past the latest instant
  // the attorney can still answer (the start less the pre-slot interval).
  const heldSeconds = (validity: number): number => {
    if (reservation === null || responseWindow === null) {
      return validity;
    }
    const bound = Math.min(validity, reservation + responseWindow);
    if (view.path === "instant") {
      return bound;
    }
    return respondByLatest === null
      ? bound
      : Math.min(
          bound,
          Math.max(
            60,
            Math.floor((Date.parse(respondByLatest) - Date.now()) / 1000),
          ),
        );
  };
  const payWithin =
    reservation === null
      ? null
      : `Complete payment within ${responseWindowText(reservation)}`;
  const profile = profileView?.status === "ready" ? profileView : null;
  const name =
    view.attorneyName ?? profile?.profile.displayName ?? "The attorney";
  const first = firstNameOf(view.attorneyName) ?? "the attorney";
  const option = view.option;
  const quote = view.notice === null ? view.quote : null;
  const editing = values.edit === "1";
  const chooserOpen = view.notice !== null || editing;
  const referralBase = `/client/requests/new?referral=${view.referralId}`;
  const keptChoice = [
    referralBase,
    ...(option === null ? [] : [`option=${optionValueOf(option)}`]),
    ...(view.slotStart === null || slotKeyOf(view.slotStart) === null
      ? []
      : [`slot=${slotKeyOf(view.slotStart)}`]),
    ...(view.price === null
      ? []
      : [`price=${priceKeyOf(view.price.minor, view.price.currency)}`]),
  ].join("&");
  const profileHref =
    view.booking === null
      ? null
      : `/attorneys/${view.booking.attorneyId}?jurisdiction=${view.booking.jurisdictionId}`;
  // DEV-001 release 6 staging fixes (D-B): "Change" opens the Review of this
  // same choice, where the client picks another of their legal matters that
  // this attorney handles here, or starts a new one (null without a complete
  // choice).
  const changeSelection =
    view.booking === null
      ? null
      : selectionFrom({
          attorney: view.booking.attorneyId,
          jurisdiction: view.booking.jurisdictionId,
          availability: "any",
          page: "1",
          path: view.path,
        });
  const changeChoice =
    option === null
      ? null
      : bookingChoiceFrom({
          option: optionValueOf(option),
          slot:
            view.slotStart === null
              ? undefined
              : (slotKeyOf(view.slotStart) ?? undefined),
          price:
            view.price === null
              ? undefined
              : (priceKeyOf(view.price.minor, view.price.currency) ??
                undefined),
        });
  const changeMatterHref =
    changeSelection === null || changeChoice === null
      ? null
      : reviewSelectionPathOf(changeSelection, changeChoice);
  const askedOption =
    query.option !== null && query.option !== "invalid" ? query.option : null;
  return (
    <SitePage session={shell.session} signOut={signOut}>
      <div className="rz-rq-page">
        <div className="wrap m4-rq l-pt32-pb88-mw1200">
          {profileHref === null ? (
            BACK_TO_ACCOUNT
          ) : (
            <AppLink className="link sm row l-g6" href={profileHref}>
              <BackIcon />
              <span>{`Back to ${name}’s profile`}</span>
            </AppLink>
          )}
          <div className="row between l-mt14-aiflex-end rz-rq-head">
            <h1 className="h2 l-fs38">Review and send</h1>
            {STEPS}
          </div>
          {view.notice === null ? null : (
            <NoticeBar
              notice={view.notice}
              actions={
                profile !== null && view.booking !== null ? (
                  <AppLink
                    className="btn btn-line btn-sm"
                    href="#review-chooser"
                  >
                    Choose again
                  </AppLink>
                ) : null
              }
            />
          )}
          <RequestDraft>
            <div className="m4-g2 l-dgrid-colsmm0-1fr-360-g28-mt24-aistart rz-rq-grid">
              <div className="stack l-g16 rz-rq-main">
                <section
                  className="panel l-p24-26"
                  aria-labelledby="request-review-who"
                >
                  <div className="row between">
                    <p className="h4 l-fs16" id="request-review-who">
                      Attorney and consultation
                    </p>
                    {chooserOpen || profile === null ? null : (
                      <AppLink
                        className="link sm"
                        href={`${keptChoice}&edit=1`}
                        scroll={false}
                      >
                        Edit
                      </AppLink>
                    )}
                  </div>
                  <AttorneyLine
                    name={name}
                    profile={profile}
                    photoUrl={
                      view.booking === null
                        ? null
                        : (photos.get(view.booking.attorneyId) ?? null)
                    }
                  />
                  <ChoiceFacts
                    path={view.path}
                    durationMinutes={
                      option?.durationMinutes ??
                      askedOption?.durationMinutes ??
                      null
                    }
                    modality={option?.modality ?? askedOption?.modality ?? null}
                    slotStart={view.slotStart}
                    attorneyZone={
                      attorneyZone ?? profile?.profile.schedulingZone ?? null
                    }
                    attorneyFirst={first}
                  />
                  <p className="xs subtle l-mt14">
                    {view.path === "scheduled" ? (
                      <>
                        <LocalZoneLabel named />. {REVIEW_NOTE}
                      </>
                    ) : (
                      REVIEW_NOTE
                    )}
                  </p>
                  {chooserOpen && profile !== null && view.booking !== null ? (
                    <ReviewChooser
                      referralId={view.referralId}
                      path={view.path}
                      profile={profile}
                      attorneyId={view.booking.attorneyId}
                      jurisdictionId={view.booking.jurisdictionId}
                      initial={{
                        length:
                          option?.durationMinutes ??
                          askedOption?.durationMinutes ??
                          null,
                        type: option?.modality ?? askedOption?.modality ?? null,
                        slot:
                          view.notice?.kind === "slot-unavailable"
                            ? null
                            : view.slotStart,
                      }}
                    />
                  ) : null}
                </section>
                <section
                  className="panel l-p24-26"
                  aria-labelledby="request-review-matter"
                >
                  <p className="h4 l-fs16" id="request-review-matter">
                    Your legal matter
                  </p>
                  {matter === null ? (
                    <p className="sm muted l-mt10">
                      Your legal matter can’t be shown right now.
                    </p>
                  ) : (
                    <>
                      <div className="m4-g2b rz-rq-matter">
                        <div className="stack l-g2">
                          <span className="xs subtle">Practice area</span>
                          <span className="sm l-fw600">
                            {matter.practiceArea ?? "Practice area not chosen"}
                          </span>
                        </div>
                      </div>
                      <p className="row l-g10 l-mt10">
                        <AppLink
                          className="link sm"
                          href={`/client/intakes/${matter.intakeId}`}
                        >
                          See what you told us
                        </AppLink>
                        {changeMatterHref === null ? null : (
                          <AppLink className="link sm" href={changeMatterHref}>
                            Change legal matter
                          </AppLink>
                        )}
                      </p>
                    </>
                  )}
                </section>
                {quote === null || quote.status !== "priced" ? null : (
                  <section className="panel l-p24-26" aria-label="Your message">
                    <RequestMessageField messageMaximum={view.messageMaximum} />
                    <RequestVoiceMemo
                      intakeId={matter === null ? null : matter.intakeId}
                    />
                    <RequestDocumentsSection
                      intakeId={matter === null ? null : matter.intakeId}
                    />
                  </section>
                )}
              </div>
              <aside
                className="panel l-p24-possticky-t20 rz-rq-aside"
                aria-labelledby="request-review-price"
              >
                <p className="h4 l-fs16" id="request-review-price">
                  Price
                </p>
                {quote !== null &&
                option !== null &&
                quote.status === "priced" ? (
                  <>
                    <div className="stack l-g10-mt14">
                      <PriceRow
                        label={`Attorney fee · ${durationText(option.durationMinutes)}`}
                      >
                        {moneyText(quote.listedPriceMinor, quote.currency)}
                      </PriceRow>
                      <PriceRow label="Rosuno client fee" muted>
                        {moneyText(quote.clientFeeMinor, quote.currency)}
                      </PriceRow>
                      <PriceRow label="Other required fees" muted>
                        {moneyText(quote.otherFeeMinor, quote.currency)}
                      </PriceRow>
                      <div className="row between l-pt12-bt1-solid-line">
                        <span className="sm l-fw600">Total</span>
                        <span className="h4 num l-fs20">
                          {moneyText(quote.totalMinor, quote.currency)}
                        </span>
                      </div>
                      <span className="xs subtle">
                        {QUOTE_NOTE} The price is held for{" "}
                        {validityText(heldSeconds(quote.validitySeconds))} after
                        you confirm.
                      </span>
                      <span className="xs subtle">
                        <LocalZoneLabel named />. {SERVER_TIME_DECIDES_NOTE}
                      </span>
                      {/* DEV-001 release 6 (pass 18e; owner decision #53):
                          on Staging or in development the fees come from
                          test configuration (never in Production). */}
                      {isPreProductionEnvironment() ? (
                        <span className="xs rz-testnote">
                          <span className="tag rz-testmark">
                            {DEVELOPMENT_TEST_POLICY_NOTE}
                          </span>
                        </span>
                      ) : null}
                    </div>
                    <div className="stack l-g10-mt18-p14-r12-bgpaper">
                      <div className="row rz-rq-pay">
                        <PayStepIcon />
                        <span className="xs subtle">
                          {view.path === "instant"
                            ? `When you send, you go straight to payment.${payWithin === null ? "" : ` ${payWithin}.`} ${first === "the attorney" ? "The attorney" : first} sees your request once your payment is checked, and then has ${responseWindow === null ? "a few minutes" : `up to ${responseWindowText(responseWindow)}`} to respond.`
                            : `When you send, you go straight to payment. The time you chose is held while ${first} reviews your request. It’s confirmed only if they accept.`}{" "}
                          {view.path === "instant" ? null : modelSLatest !==
                            null ? (
                            // DEV-001 release 6 staging fixes (P4, Model S):
                            // the reference sentence above plus the latest
                            // deadline the model gives this time.
                            <>
                              {payWithin === null ? null : `${payWithin}. `}
                              {"They’ll respond by "}
                              <LocalTime at={modelSLatest} style="day-time" />
                              {" (your time) at the latest."}
                            </>
                          ) : responseWindow === null ? (
                            // DEV-001 release 6 staging fixes (P4): an honest
                            // line when the window cannot be read.
                            "How long they have to respond is set by Rosuno’s policy; you’ll see the exact time once you send."
                          ) : (
                            // DEV-001 release 6 staging fixes (M1): the
                            // held time ends sooner when the time starts
                            // first, and that is the deadline shown;
                            // CORRECTIONS-SPEC item 5: the payment comes
                            // first, then the attorney's window.
                            <>
                              {payWithin === null
                                ? `They have up to ${responseWindowText(responseWindow)} to respond`
                                : `${payWithin}; then they have up to ${responseWindowText(responseWindow)} to respond`}
                              {respondByLatest === null ? (
                                ", or until shortly before your time if that comes first."
                              ) : (
                                <>
                                  {", ending no later than "}
                                  <LocalTime
                                    at={respondByLatest}
                                    style="day-time"
                                  />
                                  .
                                </>
                              )}{" "}
                              You’ll see the exact time once you send.
                            </>
                          )}
                        </span>
                      </div>
                      <SavedMethodsNote icon={<PayStepIcon />} />
                    </div>
                    <p className="xs subtle l-mt16">
                      {`Legal services are provided by ${name}, an independent attorney. Rosuno is a technology platform and doesn’t provide legal services. By sending, you agree to the `}
                      <span className="ph">
                        [consultation terms — pending counsel]
                      </span>
                      .
                    </p>
                    <div className="l-mt18">
                      <ConfirmRequestForm
                        referralId={view.referralId}
                        path={view.path}
                        modality={option.modality}
                        durationMinutes={option.durationMinutes}
                        slotStart={view.slotStart}
                        messageMaximum={view.messageMaximum}
                        price={
                          priceKeyOf(quote.listedPriceMinor, quote.currency) ??
                          ""
                        }
                        total={
                          priceKeyOf(quote.totalMinor, quote.currency) ?? ""
                        }
                      />
                      <p className="xs subtle l-mt10-tacenter">
                        {`Nothing is booked until ${first} accepts.`}
                      </p>
                    </div>
                  </>
                ) : (
                  <p className="sm muted l-mt14">
                    {view.options.length === 0
                      ? PRICING_NOT_AVAILABLE
                      : view.notice !== null
                        ? "The price is shown once your choice is complete and current."
                        : quote !== null && quote.status !== "priced"
                          ? quoteStatusText(quote.status)
                          : PRICING_NOT_AVAILABLE}
                  </p>
                )}
              </aside>
            </div>
          </RequestDraft>
        </div>
      </div>
    </SitePage>
  );
}

type ReadyBookingReview = Extract<
  Awaited<ReturnType<typeof resolveBookingReview>>,
  { readonly status: "ready" }
>;

// DEV-001 release 6 (pass 18b; the owner's directive: "Do not send clients
// into a separate legal-matter dashboard merely because a consultation
// requires intake information"): the legal matter answered right here, from
// the current published question set (a draft the client started is
// resumed), with the booking's checked selection and choice carried as the
// form's hidden fields; the Legal matters area stays for later management.
function InlineMatter({ view }: { readonly view: ReadyBookingReview }) {
  const matter = view.matter;
  if (matter === null || matter.status !== "ready") {
    return (
      <p className="sm muted l-mt10">
        {matter?.status === "not-available"
          ? "Legal matters can’t be started right now. Nothing has been sent; please try again later."
          : "Your legal matter can’t be shown right now. Nothing has been sent; please try again."}
      </p>
    );
  }
  const choiceFields = bookingChoiceQuery(view.choice).map((pair) => {
    const [name, value] = pair.split("=");
    return [name, value] as const;
  });
  return (
    <div className="stack l-g10 l-mt10">
      <p className="sm">
        {matter.draft === null ? BOOKING_MATTER_INTRO : BOOKING_MATTER_RESUMED}
      </p>
      <BookingMatterForm
        selectionFields={selectionFields(view.selection)}
        choiceFields={choiceFields}
        draft={matter.draft}
        questions={matter.questions}
        description={matter.description}
        prefilled={matter.prefilled}
      />
    </div>
  );
}

// DEV-001 release 6 (pass 17b): the Review of a choice whose legal matter is
// not yet chosen (the booking continuation's own values).
async function ChoiceReview({
  session,
  values,
}: {
  readonly session: ShellView["session"];
  readonly values: ReviewQuery;
}) {
  const selection = selectionOf(values);
  const choice = bookingChoiceOf(values);
  const view = await resolveBookingReview(DISCOVERY_SOURCES, selection, choice);
  if (view.status === "invalid") {
    notFound();
  }
  if (view.status === "sign-in-required") {
    redirect(view.signInHref);
  }
  if (view.status === "denied") {
    return (
      <RequestFrame session={session} title="Request unavailable">
        <Alert tone="error" title="Not available for this account" role="alert">
          Requesting a consultation is available to signed-in client accounts.
        </Alert>
      </RequestFrame>
    );
  }
  if (view.status === "not-available") {
    return (
      <RequestFrame session={session} title="Attorney not available">
        <Alert tone="warning" title="This attorney can’t be booked right now">
          This attorney is not currently listed for this search. Nothing has
          been sent. Return to the directory and choose again.
        </Alert>
        <AppLink className="btn btn-line rz-rq-start" href="/find-an-attorney">
          Back to the directory
        </AppLink>
      </RequestFrame>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "consultation_request.view_unavailable", {
      route: "/client/requests/new",
      outcome: view.status,
    });
    return (
      <RequestFrame session={session} title="Request unavailable">
        <Alert tone="error" title="Something went wrong" role="alert">
          This request could not be shown right now. Please try again later.
        </Alert>
        {BACK_TO_ACCOUNT}
      </RequestFrame>
    );
  }
  const photos = await resolvePublicPhotoPaths(ATTORNEY_PHOTO_SOURCES, [
    view.selection.attorneyId,
  ]);
  const name = view.profile.profile.displayName;
  const path = view.selection.requestPath ?? "scheduled";
  const offer: PublicOffer | null = view.offer;
  const price: PriceSnapshot | null = view.price;
  const editHref = panelPathOf(view.selection, view.choice);
  const chooseAgainHref = panelPathOf(
    view.selection,
    view.choice,
    view.notice?.kind !== "slot-unavailable",
  );
  return (
    <SitePage session={session} signOut={signOut}>
      <div className="rz-rq-page">
        <div className="wrap m4-rq l-pt32-pb88-mw1200">
          <AppLink className="link sm row l-g6" href={editHref}>
            <BackIcon />
            <span>{`Back to ${name}’s profile`}</span>
          </AppLink>
          <div className="row between l-mt14-aiflex-end rz-rq-head">
            <h1 className="h2 l-fs38">Review and send</h1>
            {STEPS}
          </div>
          {view.notice === null ? null : (
            <NoticeBar
              notice={view.notice}
              actions={
                <AppLink className="btn btn-line btn-sm" href={chooseAgainHref}>
                  Choose again
                </AppLink>
              }
            />
          )}
          <div className="m4-g2 l-dgrid-colsmm0-1fr-360-g28-mt24-aistart rz-rq-grid">
            <div className="stack l-g16 rz-rq-main">
              <section
                className="panel l-p24-26"
                aria-labelledby="request-review-who"
              >
                <div className="row between">
                  <p className="h4 l-fs16" id="request-review-who">
                    Attorney and consultation
                  </p>
                  <AppLink className="link sm" href={editHref}>
                    Edit
                  </AppLink>
                </div>
                <AttorneyLine
                  name={name}
                  profile={view.profile}
                  photoUrl={photos.get(view.selection.attorneyId) ?? null}
                />
                <ChoiceFacts
                  path={path}
                  durationMinutes={offer?.durationMinutes ?? null}
                  modality={offer?.modality ?? null}
                  slotStart={view.slotStart}
                  attorneyZone={view.profile.profile.schedulingZone}
                  attorneyFirst={firstNameOf(name) ?? "the attorney"}
                />
                <p className="xs subtle l-mt14">
                  {path === "scheduled" ? (
                    <>
                      <LocalZoneLabel named />. {REVIEW_NOTE}
                    </>
                  ) : (
                    REVIEW_NOTE
                  )}
                </p>
              </section>
              <section
                className="panel l-p24-26"
                aria-labelledby="request-review-matter"
              >
                <p className="h4 l-fs16" id="request-review-matter">
                  Your legal matter
                </p>
                {view.notice !== null ? (
                  <p className="sm muted l-mt10">
                    Choose your consultation again first; your legal matter is
                    chosen next.
                  </p>
                ) : view.intakes.length === 0 ? (
                  <>
                    {/* DEV-001 release 6 staging fixes (D-B): open matters,
                        none in a practice area this attorney handles here. */}
                    {view.unmatchedIntakes > 0 ? (
                      <div className="l-mt14">
                        <Alert tone="warning" title={MATTER_MISMATCH_TITLE}>
                          {matterMismatchText(name)}
                        </Alert>
                      </div>
                    ) : null}
                    <InlineMatter view={view} />
                  </>
                ) : (
                  <div className="l-mt14">
                    {view.moreIntakes ? (
                      <p className="xs subtle">
                        Your newest legal matters are shown.
                      </p>
                    ) : null}
                    {view.unmatchedIntakes > 0 ? (
                      <p className="xs subtle">{matterMatchesOnlyText(name)}</p>
                    ) : null}
                    <SelectionForm
                      selection={view.selection}
                      choice={view.choice}
                      intakes={view.intakes}
                      submitLabel="Continue with this legal matter"
                    />
                    {view.matter?.status === "ready" ? (
                      <details className="rz-rq-newmatter">
                        <summary className="link sm">
                          This is about something else: start a new legal matter
                        </summary>
                        <InlineMatter view={view} />
                      </details>
                    ) : null}
                  </div>
                )}
              </section>
            </div>
            <aside
              className="panel l-p24-possticky-t20 rz-rq-aside"
              aria-labelledby="request-review-price"
            >
              <p className="h4 l-fs16" id="request-review-price">
                Price
              </p>
              {offer === null || price === null ? (
                <p className="sm muted l-mt14">
                  The price is shown once your choice is complete and current.
                </p>
              ) : (
                <div className="stack l-g10-mt14">
                  <PriceRow
                    label={`Attorney fee · ${durationText(offer.durationMinutes)}`}
                  >
                    {moneyText(price.minor, price.currency)}
                  </PriceRow>
                  <span className="xs subtle">
                    The Rosuno client fee, any other required fees and the total
                    are shown next, once your legal matter is saved, before
                    anything is sent or paid.
                  </span>
                </div>
              )}
            </aside>
          </div>
        </div>
      </div>
    </SitePage>
  );
}
