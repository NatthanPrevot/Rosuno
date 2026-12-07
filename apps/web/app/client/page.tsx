// Protected client workspace overview (P5-001; MVP-001 S11 pass 2B, MBS
// section 18.2 "home / dashboard"; DEV-001: the owner's UI/UX design, the
// client account's Overview).
//
// Rendered on the server for every request: the trusted server session, the
// trusted client principal source and the Security Shell decide access, and
// the client's own Consultations are read through the request's own session
// under the database's row policies (the existing S11 read, decided again by
// the database). The page reads no route parameter, query value, header,
// cookie, or form field of its own. An admitted client sees the Consultation
// in progress or ready now, or else the next upcoming one, as the design's
// next-consultation card (or the design's "No upcoming consultations" and
// first-visit states), and the recent activity from the client's own
// notification center (the existing S10 read). The client's Intakes are
// listed on the Legal matters page. Refused and unavailable requests each see
// one fixed message and no data; an unavailable workspace also writes one log
// line with no client data.
//
// DEV-001: the owner's UI/UX design's "Awaiting attorney response": the first
// page of the client's own open Requests (the client_requests read, through
// the participant workspace sources, which re-verify the client), each with
// the attorney's presentable name, the path, the time asked for and the
// response deadline (UTC) and a link to its request page; one the server
// reports past its deadline is shown expired, as the request page shows it.
// Nothing else of a Request (no message, amount or quote) is read here. With
// none the card is not shown, as in the design; an unreadable list shows the
// card's unavailable line and writes one log line with no client data.
//
// DEV-001 (journey fixes; screenshot 10, CX-04): the next-consultation card
// names the attorney and the practice area (client_consultation_parties, the
// read the consultation pages use, made only when there is a card to show)
// and says "Join" when the room is ready or live, linking to the
// consultation page's join form; times are shown in the viewer's own time
// zone, and the page refreshes itself every 30 seconds while visible.

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  clientDisplayStateOf,
  resolveClientConsultationParties,
  resolveClientConsultations,
  type ClientConsultationEntry,
} from "../../src/application/consultation-outcomes.ts";
import {
  resolveClientNotifications,
  type CenterEntry,
} from "../../src/application/notification-center.ts";
import {
  clientHomeOf,
  resolveClientRequests,
} from "../../src/application/participant-workspaces.ts";
import { resolveTimingViews } from "../../src/application/consultation-timing.ts";
import { getShellView } from "../../src/application/shell.ts";
import { CLIENT_CENTER_SOURCES } from "../../src/infrastructure/communications/communication-adapter.ts";
import { CLIENT_OUTCOME_SOURCES } from "../../src/infrastructure/consultations/completion-adapter.ts";
import { CLIENT_TIMING_SOURCES } from "../../src/infrastructure/consultations/consultation-timing-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../src/infrastructure/identity/server-session-source.ts";
import { logRequestEvent } from "../../src/infrastructure/observability/request-log.ts";
import { CLIENT_WORKSPACE_SOURCES } from "../../src/infrastructure/workspaces/workspace-adapter.ts";
import {
  AwaitingRequests,
  ClientAccount,
  ClientGate,
  ClientPill,
  ConsultationTile,
  ModalityIcon,
  clockText,
  dayText,
  monthDayText,
} from "../../src/presentation/client-account.tsx";
import {
  consultationOfLink,
  notificationLabelFor,
} from "../../src/presentation/communication-labels.ts";
import {
  CLIENT_STATE_LABELS,
  durationText,
  firstNameOf,
  modalityText,
  PATH_LABELS,
} from "../../src/presentation/consultation-labels.ts";
import {
  timingStatusOf,
  type TimingStatus,
} from "../../src/presentation/consultation-timing-labels.ts";
import { Alert, AppLink } from "../../src/presentation/design-system.tsx";
import { LiveRefresh } from "../../src/presentation/live-refresh.tsx";
import { LocalTime } from "../../src/presentation/local-time.tsx";
import { RichText } from "../../src/presentation/rich-text.tsx";
import { SitePage } from "../../src/presentation/site-chrome.tsx";
import { SECTION_UNAVAILABLE } from "../../src/presentation/workspace-labels.ts";
import { signOut } from "../sign-in/actions.ts";

export const metadata: Metadata = {
  title: "Client workspace",
  robots: { index: false, follow: false },
};

// The design's recent activity shows the latest few entries; the full list
// is the notification center.
const RECENT_ACTIVITY = 5;

// DEV-001 release 6 staging fixes (P2): a reference-model consultation's
// card also carries its one deadline's short line and the design's pill.
function NextConsultation({
  entry,
  current,
  attorneyName,
  practiceArea,
  timing = null,
}: {
  readonly entry: ClientConsultationEntry;
  readonly current: boolean;
  readonly attorneyName: string | null;
  readonly practiceArea: string | null;
  readonly timing?: TimingStatus | null;
}) {
  const shown = clientDisplayStateOf(entry);
  const state = CLIENT_STATE_LABELS[shown];
  const joinNow = shown === "ready" || shown === "live";
  return (
    <section className="cx-card cx-next" aria-labelledby="cx-next-h">
      <ConsultationTile modality={entry.modality} size="next" />
      <div className="cx-next-main">
        <div className="cx-next-top">
          <h2 className="cx-eyebrow" id="cx-next-h">
            {current ? "Current consultation" : "Next consultation"}
          </h2>
          <ClientPill tone={timing?.pill == null ? state.tone : "warning"}>
            {timing?.pill ?? state.label}
          </ClientPill>
        </div>
        {timing === null || timing.line.length === 0 ? null : (
          <p className="cx-next-meta">
            <RichText text={timing.line} />
          </p>
        )}
        {entry.bookingStart === null ? (
          <p className="cx-when">
            <span className="nw">{PATH_LABELS[entry.path]}</span>
          </p>
        ) : (
          <p className="cx-when">
            <span className="nw">
              <LocalTime at={entry.bookingStart} style="day-time" />
            </span>
          </p>
        )}
        {attorneyName === null && practiceArea === null ? null : (
          <p className="cx-next-who">
            {attorneyName === null ? null : (
              <span className="nw">{attorneyName}</span>
            )}
            {attorneyName === null || practiceArea === null ? null : (
              <span className="cx-sep">·</span>
            )}
            {practiceArea === null ? null : (
              <span className="cx-next-area">{practiceArea}</span>
            )}
          </p>
        )}
        <p className="cx-next-meta">
          {entry.durationMinutes === null ? null : (
            <>
              <span className="nw">{durationText(entry.durationMinutes)}</span>
              <span className="cx-sep">·</span>
            </>
          )}
          <span className="nw cux-ty">
            <ModalityIcon modality={entry.modality} />
            <span>{modalityText(entry.modality)}</span>
          </span>
        </p>
      </div>
      <div className="cx-next-act">
        {joinNow ? (
          <AppLink
            className="btn btn-ink"
            href={`/client/consultations/${entry.id}#room`}
          >
            Join
          </AppLink>
        ) : (
          <>
            {/* DEV-001 pass 3 (N-C5): Join is offered once the room opens;
                until then it is shown disabled with the opening time. */}
            {entry.opensAt === null ? null : (
              <>
                <button
                  className="btn btn-ink"
                  type="button"
                  disabled
                  aria-describedby={`join-opens-${entry.id}`}
                >
                  Join
                </button>
                <span className="xs subtle" id={`join-opens-${entry.id}`}>
                  {"Join opens at "}
                  <LocalTime at={entry.opensAt} style="day-time" />
                </span>
              </>
            )}
            <AppLink
              className="btn btn-line btn-sm"
              href={`/client/consultations/${entry.id}`}
            >
              View details
            </AppLink>
          </>
        )}
      </div>
    </section>
  );
}

function ActivityItem({
  entry,
  attorney,
}: {
  readonly entry: CenterEntry;
  // The linked Consultation's attorney's first name, when the parties read
  // names them.
  readonly attorney: string | null;
}) {
  const label = notificationLabelFor(entry.type, "client", attorney);
  const attention =
    entry.acknowledgementRequired && entry.state !== "acknowledged";
  const text = (
    <>
      <span className="cx-at">{label}</span>
      <span className="cx-aw">{monthDayText(entry.createdAt)}</span>
    </>
  );
  return (
    <div className={attention ? "cx-act unread" : "cx-act"}>
      <span className="cx-adot" aria-hidden="true" />
      {entry.linkPath === null ? (
        <span className="cx-abtn">{text}</span>
      ) : (
        <AppLink className="cx-abtn" href={entry.linkPath}>
          {text}
        </AppLink>
      )}
      {entry.type === "review_available" ? (
        <AppLink className="btn btn-line btn-sm" href="/client/reviews">
          Leave a review
        </AppLink>
      ) : null}
    </div>
  );
}

export default async function ClientWorkspacePage() {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const view = await resolveClientConsultations(CLIENT_OUTCOME_SOURCES);
  if (view.status === "sign-in-required") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Sign in to continue">
          <p className="sm muted">Sign in to see your account.</p>
          <AppLink
            className="btn btn-ink"
            href="/sign-in?continuation=%2Fclient"
          >
            Sign in
          </AppLink>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status === "denied") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Client workspace unavailable">
          <Alert
            tone="error"
            title="Not available for this account"
            role="alert"
          >
            The client workspace is available to signed-in client accounts.
          </Alert>
          <AppLink className="cx-link" href="/">
            Return to the home page
          </AppLink>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "client_workspace.unavailable", {
      route: "/client",
      outcome: view.status,
    });
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Client workspace unavailable">
          <Alert tone="error" title="Something went wrong" role="alert">
            Your workspace could not be shown. Please try again later.
          </Alert>
        </ClientGate>
      </SitePage>
    );
  }
  const home = clientHomeOf(view, Date.now());
  const focus = home === null ? null : (home.active[0] ?? home.next);
  const center = await resolveClientNotifications(CLIENT_CENTER_SOURCES);
  if (center.status !== "ready") {
    await logRequestEvent("warn", "client_workspace.unavailable", {
      route: "/client",
      operation: "resolveClientNotifications",
      outcome: center.status,
    });
  }
  // DEV-001: the owner's UI/UX design's "Awaiting attorney response": the
  // first page of the client's own open Requests, after the existing reads.
  const requests = await resolveClientRequests(
    CLIENT_WORKSPACE_SOURCES,
    "open",
    "1",
  );
  if (requests.status !== "ready") {
    await logRequestEvent("warn", "client_workspace.unavailable", {
      route: "/client",
      operation: "resolveClientRequests",
      outcome: requests.status,
    });
  }
  const open = requests.status === "ready" ? requests.requests : [];
  // Requests still awaiting the attorney (one shown expired is not): as in
  // the design, they stand in for the "No upcoming consultations" card.
  const awaiting = open.filter((entry) => entry.displayState !== "expired");
  const activity =
    center.status === "ready" ? center.entries.slice(0, RECENT_ACTIVITY) : [];
  const firstVisit =
    view.entries.length === 0 &&
    center.status === "ready" &&
    center.entries.length === 0 &&
    requests.status === "ready" &&
    open.length === 0;
  const pendingCard = requests.status !== "ready" || open.length > 0;
  // DEV-001: the next consultation's attorney and practice area, read only
  // when the card is shown (DEV-001 release 6 staging fixes, P2: or when a
  // recent joining notice names its attorney).
  const parties =
    focus === null &&
    !activity.some((entry) => entry.type === "consultation_joinable")
      ? null
      : await resolveClientConsultationParties(CLIENT_OUTCOME_SOURCES);
  const attorneyOf = (entry: CenterEntry): string | null => {
    const id = consultationOfLink(entry.linkPath);
    return id === null || parties === null || parties.status !== "ready"
      ? null
      : firstNameOf(parties.parties.get(id)?.attorneyName ?? null);
  };
  const party =
    focus !== null && parties !== null && parties.status === "ready"
      ? (parties.parties.get(focus.id) ?? null)
      : null;
  const focusTiming =
    focus === null
      ? undefined
      : (await resolveTimingViews(CLIENT_TIMING_SOURCES, [focus.id])).get(
          focus.id,
        );
  const focusStatus =
    focusTiming === undefined
      ? null
      : timingStatusOf(focusTiming, focusTiming.server_now, {
          attorney: party?.attorneyName ?? null,
          client: null,
        });
  return (
    <SitePage session={shell.session} signOut={signOut}>
      <LiveRefresh seconds={30} />
      <ClientAccount area="overview" heading="Overview">
        <div className="cx-ov2">
          {home === null ? (
            <section className="cx-card cx-none" aria-labelledby="cx-none-h">
              <div>
                <h2 className="cx-ct2" id="cx-none-h">
                  Your consultations
                </h2>
                <p className="sm muted l-mt4">
                  Your consultations could not be shown right now.
                </p>
              </div>
            </section>
          ) : focus !== null ? (
            <NextConsultation
              entry={focus}
              current={home.active.length > 0}
              attorneyName={party?.attorneyName ?? null}
              practiceArea={party?.practiceArea ?? null}
              timing={focusStatus}
            />
          ) : firstVisit ? (
            <section
              className="cx-card cx-empty-hero"
              aria-labelledby="cx-start-h"
            >
              <div>
                <p className="cx-eyebrow">Welcome to Rosuno</p>
                <h2 className="h3 l-mt8" id="cx-start-h">
                  Let’s find you the right attorney
                </h2>
                <p className="sm muted l-mt8-mw420">
                  Browse attorneys, or answer a few questions about your matter.
                  You choose who to contact.
                </p>
                <div className="row l-g10-mt20-fwrwrap">
                  <AppLink className="btn btn-ink" href="/client/intakes">
                    Help me find an attorney
                  </AppLink>
                  <AppLink className="btn btn-line" href="/find-an-attorney">
                    Browse attorneys
                  </AppLink>
                </div>
              </div>
              <ol className="cx-steps" aria-label="How a consultation works">
                <li className="cx-step">
                  <b>1</b>
                  <span>
                    Send a request — now, or for a time that suits you.
                  </span>
                </li>
                <li className="cx-step">
                  <b>2</b>
                  <span>
                    The attorney accepts or declines. Nothing is booked until
                    they accept.
                  </span>
                </li>
                <li className="cx-step">
                  <b>3</b>
                  <span>Meet by video or audio call in your browser.</span>
                </li>
              </ol>
            </section>
          ) : awaiting.length > 0 ? null : (
            <section className="cx-card cx-none" aria-labelledby="cx-none-h">
              <div>
                <h2 className="cx-ct2" id="cx-none-h">
                  No upcoming consultations
                </h2>
                <p className="sm muted l-mt4">
                  When an attorney accepts a request, it appears here.
                </p>
              </div>
              <AppLink className="btn btn-ink" href="/find-an-attorney">
                Find an attorney
              </AppLink>
            </section>
          )}
          {firstVisit ? null : (
            <div className={pendingCard ? "cx-ov2-row" : "cx-ov2-row one"}>
              <AwaitingRequests view={requests} primary={focus === null} />
              <section className="cx-card cx-sec" aria-labelledby="cx-act-h">
                <div className="cx-ch">
                  <h2 className="cx-ct2" id="cx-act-h">
                    Recent activity
                  </h2>
                  <AppLink
                    className="cx-link"
                    href="/client/consultations?show=past"
                  >
                    Past consultations
                  </AppLink>
                </div>
                {center.status !== "ready" ? (
                  <p className="cx-once">{SECTION_UNAVAILABLE}</p>
                ) : activity.length === 0 ? (
                  <p className="cx-once">No recent activity.</p>
                ) : (
                  <div className="cx-list2">
                    {activity.map((entry) => (
                      <ActivityItem
                        key={entry.id}
                        entry={entry}
                        attorney={attorneyOf(entry)}
                      />
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
        <nav className="rz-cx-links" aria-label="More in your account">
          <AppLink className="cx-link" href="/client/messages">
            Messages
          </AppLink>
          {/* DEV-001 pass 9 (PASS3 REC-5): the documents across them. */}
          <AppLink className="cx-link" href="/client/documents">
            Documents
          </AppLink>
          <AppLink className="cx-link" href="/client/reviews">
            Your reviews
          </AppLink>
          <AppLink className="cx-link" href="/client/notifications">
            All notifications
          </AppLink>
          <AppLink className="cx-link" href="/client/privacy">
            Privacy & data
          </AppLink>
        </nav>
      </ClientAccount>
    </SitePage>
  );
}
