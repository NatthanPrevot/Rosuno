// One of the client's Consultation Requests (MVP-001 S6; MBS sections 11 and
// 18.6; DM sections 2.5 and 2.6).
//
// Rendered on the server for every request. The route segment only names
// which of the client's own Requests to show; another client's or an unknown
// id gets the same not-found page. The page shows the state the database
// reports (expired as soon as the server reports its deadline, quote or Hold
// passed, even before the expiry is recorded: the browser never decides
// it), the path, the attorney, the option, the held time for a scheduled
// Request, the server deadline and the quote's validity in UTC, and the
// immutable quote. While the Request is undecided and not past its deadline
// the client may withdraw it; the database decides again. MVP-001 S6 PS-A3:
// the option shows the duration the Request recorded, and the client's own
// message is shown as plain text, line by line (React escapes it; it is
// never rendered as markup). Nothing here shows anything of the attorney's
// side (S8).
//
// MVP-001 S7: the page also shows the payment step the database reports for
// the Request (an authorization before the attorney decision when the
// Request's payment flow asks for one; configuration decides), the latest
// attempt's recorded state with a link to its receipt, and, while an attempt
// can be started or continued, the authorization form. This page is where the
// payment provider's hosted page returns the client: the status shown is
// always the one Rosuno recorded, never what the browser or the provider page
// said. The wording is fixed and neutral.
//
// MVP-001 S8: the page also shows the attorney's decision the database
// reports: after an acceptance, the Consultation's state and, for a scheduled
// Request, its Booking's time (no attorney contact detail); after a decline
// or a Request that could not go ahead, a link back to the client's own
// Intake, from which the client selects an attorney again (a new Referral and
// a new Request; Rosuno names no other attorney). An accepted Request whose
// payment flow authorizes at the attorney's acceptance shows the
// authorization step (configuration decides).
//
// DEV-001: the owner's UI/UX design, the request status: the state, the
// decision, the payment step and the withdrawal in the main panel, the
// request's facts and price in the side panel. Every read, form and action
// is unchanged.
//
// DEV-001 (journey fixes; Request.dc.html status, SD-01, SD-02): the
// four-step progress, the attorney's response countdown to the earliest of
// the server's deadlines (for Talk Now, the waiting room's ring), a timeline
// of what Rosuno recorded (sent, payment authorized, the decision, the
// consultation time) and times in the viewer's own time zone. While the
// Request waits for the attorney, its payment is being confirmed or its
// Consultation is being set up, the page refreshes itself (it is also where
// the payment provider returns the client), so the acceptance and the
// consultation link appear without a reload.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  paymentCheckInFlight,
  resolvePaymentReviewOpen,
  resolveRequestPayment,
} from "../../../../src/application/client-payments.ts";
import { CHECKOUT_RETURNED } from "../../../../src/application/payments.ts";
import { clientConsultationPathFor } from "../../../../src/application/consultations.ts";
import {
  resolveConsultationRequest,
  resolveRequestDecision,
  resolveRequestResponsePreview,
  resolveCounterpartZone,
  resolveNotSentReason,
} from "../../../../src/application/consultation-request.ts";
import {
  getShellView,
  type ShellView,
} from "../../../../src/application/shell.ts";
import { isUuid } from "../../../../src/application/professional-records.ts";
import {
  Countdown,
  CountdownRing,
} from "../../../../src/presentation/countdown.tsx";
import { LiveRefresh } from "../../../../src/presentation/live-refresh.tsx";
import { firstNameOf } from "../../../../src/presentation/consultation-labels.ts";
import { DualZoneTime } from "../../../../src/presentation/dual-zone.tsx";
import { DeadlinePanel } from "../../../../src/presentation/deadline-panel.tsx";
import { NavigateWhenReady } from "../../../../src/presentation/navigate-when-ready.tsx";
import { CLIENT_CONSULTATION_SOURCES } from "../../../../src/infrastructure/consultations/consultation-adapter.ts";
import {
  LocalTime,
  LocalZoneLabel,
} from "../../../../src/presentation/local-time.tsx";
import {
  Stepper,
  Timeline,
} from "../../../../src/presentation/request-progress.tsx";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../../src/infrastructure/identity/server-session-source.ts";
import { scheduleReadPathDrains } from "../../../../src/infrastructure/jobs/read-path-drain.ts";
import { logRequestEvent } from "../../../../src/infrastructure/observability/request-log.ts";
import { CLIENT_PAYMENT_SOURCES } from "../../../../src/infrastructure/payments/payment-adapter.ts";
import { REQUEST_SOURCES } from "../../../../src/infrastructure/requests/consultation-request-adapter.ts";
import { ClientPill } from "../../../../src/presentation/client-account.tsx";
import {
  Alert,
  AppLink,
  Text,
} from "../../../../src/presentation/design-system.tsx";
import {
  CONSULTATION_STATE_TEXT,
  COULD_NOT_PROCEED_LABEL,
  DECISION_ACCEPTED,
  DECISION_CONSULTATION_PENDING,
  DECISION_COULD_NOT_PROCEED,
  DECISION_DECLINED,
  durationText,
  EXPIRED_NOTE,
  modalityText,
  NOT_SENT_LABEL,
  NOT_SENT_PAID_NOTE,
  NOT_SENT_TIME_GONE_NOTE,
  NOT_SENT_UNPAID_NOTE,
  moneyText,
  REQUEST_PATH_LABELS,
  REQUEST_STATE_LABELS,
  responseWindowText,
  SELECT_AGAIN_LABEL,
  SERVER_TIME_DECIDES_NOTE,
  utcText,
  YOUR_MESSAGE,
} from "../../../../src/presentation/request-labels.ts";
import {
  AUTHORIZE_LABEL,
  CONTINUE_LABEL,
  PAYMENT_NOT_COMPLETED,
  PAYMENT_STATE_LABELS,
  paymentStatusLines,
  PAYMENT_STATUS_NOTE,
  PAYMENT_STEP_TEXT,
} from "../../../../src/presentation/payment-labels.ts";
import { SitePage } from "../../../../src/presentation/site-chrome.tsx";
import { signOut } from "../../../sign-in/actions.ts";
import { AuthorizePaymentForm, WithdrawRequestForm } from "./forms.tsx";
import {
  pendingChange,
  resolveTimeChangeView,
} from "../../../../src/application/time-changes.ts";
import { CLIENT_TIME_CHANGE_SOURCES } from "../../../../src/infrastructure/consultations/time-change-adapter.ts";
import {
  PENDING_TITLE,
  pendingSub,
  PILL_CONFIRMED,
  REQUESTED_CHANGE_TERM,
  TAG_TIME_CHANGE_REQUESTED,
  TIMELINE_CANCELLED,
  TIMELINE_MOVED,
  TIMELINE_WAS,
  VIEW_CONSULTATION,
  waitingFor,
} from "../../../../src/presentation/time-change-labels.ts";

export const metadata: Metadata = {
  title: "Your request",
  robots: { index: false, follow: false },
};

// The page outside the request itself (sign-in, refusal, unavailable): the
// heading and one panel.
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

// The design's request status: the main panel beside the request's facts.
function StatusLayout({
  session,
  aside,
  children,
}: {
  readonly session: ShellView["session"];
  readonly aside: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <SitePage session={session} signOut={signOut}>
      <div className="wrap m4-rq l-pt32-pb88-mw1200">
        {BACK}
        <div className="m4-g2 l-dgrid-colsmm0-1fr-360-g28-aistart-mt8">
          <section
            className="panel l-p34-36-30 rz-rq-panel"
            aria-labelledby="request-title"
          >
            {children}
          </section>
          {aside}
        </div>
      </div>
    </SitePage>
  );
}

const BACK = (
  <AppLink className="link sm" href="/client">
    ← Back to your account
  </AppLink>
);

// One fact of the design's side panel and decision rows.
function Row({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="row between l-g14">
      <span className="sm muted">{label}</span>
      <span className="sm l-fw500-taright">{children}</span>
    </div>
  );
}

export default async function RequestPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly request: string }>;
  // DEV-001 (hosted E2E D1): the success return from Checkout.
  readonly searchParams: Promise<{ readonly checkout?: string | string[] }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const { request } = await params;
  const view = await resolveConsultationRequest(REQUEST_SOURCES, request);
  if (view.status === "not-found") {
    notFound();
  }
  // DEV-001 release 6 (pass 18b): the due jobs of this matter (and the
  // general backlog), drained after the response, bounded and throttled, so
  // an expiry's release and notifications run without a hosted scheduler.
  if (view.status === "ready" && isUuid(request)) {
    await scheduleReadPathDrains({ kind: "consultation_request", id: request });
  }
  if (view.status === "sign-in-required") {
    return (
      <RequestFrame session={shell.session} title="Sign in to continue">
        <Text>Sign in to your client account to see your request.</Text>
        <AppLink
          className="btn btn-ink rz-rq-start"
          href={`/sign-in?continuation=%2Fclient%2Frequests%2F${encodeURIComponent(request)}`}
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
          Requests are available to signed-in client accounts.
        </Alert>
      </RequestFrame>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "consultation_request.view_unavailable", {
      route: "/client/requests/[request]",
      outcome: view.status,
    });
    return (
      <RequestFrame session={shell.session} title="Request unavailable">
        <Alert tone="error" title="Something went wrong" role="alert">
          Your request could not be shown right now. Please try again later.
        </Alert>
        {BACK}
      </RequestFrame>
    );
  }
  const record = view.request;
  const decisionView = await resolveRequestDecision(REQUEST_SOURCES, record.id);
  if (decisionView.status !== "ready") {
    await logRequestEvent("warn", "consultation_request.view_unavailable", {
      route: "/client/requests/[request]",
      outcome: `decision-${decisionView.status}`,
    });
  }
  const decision =
    decisionView.status === "ready" ? decisionView.decision : null;
  // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC item 6): a Request
  // that never reached the attorney is "not sent".
  const notSent = decision?.endedReason === "not_sent";
  const state =
    decision?.endedReason === "could_not_proceed"
      ? COULD_NOT_PROCEED_LABEL
      : notSent
        ? NOT_SENT_LABEL
        : REQUEST_STATE_LABELS[view.displayState];
  const amounts = record.amounts;
  const paymentView = await resolveRequestPayment(
    CLIENT_PAYMENT_SOURCES,
    record.id,
  );
  if (paymentView.status !== "ready") {
    await logRequestEvent("warn", "payments.view_unavailable", {
      route: "/client/requests/[request]",
      outcome: paymentView.status,
    });
  }
  const payment = paymentView.status === "ready" ? paymentView.payment : null;
  const latest = payment?.latest ?? null;
  // DEV-001 release 6 (pass 18b): the latest attempt's status lines from
  // authoritative state only (an open payment review, the attempt's
  // recorded state and amounts).
  const paymentLines =
    latest === null
      ? []
      : paymentStatusLines({
          ...latest,
          currency: payment?.currency ?? null,
          reviewOpen: await resolvePaymentReviewOpen(
            CLIENT_PAYMENT_SOURCES,
            latest.id,
          ),
        });
  const undecided = [
    "created",
    "payment_authorized",
    "slot_held",
    "awaiting_attorney",
  ].includes(view.displayState);
  const accepted = decision !== null && decision.state === "accepted";
  // DEV-001 (hosted E2E D1): "Checking your payment" only right after a
  // success return from Checkout, while a confirmation is plausibly in
  // flight; an attempt the client left open shows the payment panel again
  // ("Continue to payment") with the server-anchored time left.
  const serverNow = CLIENT_CONSULTATION_SOURCES.clock();
  const { checkout } = await searchParams;
  const checkingPayment = paymentCheckInFlight(
    latest,
    checkout === CHECKOUT_RETURNED,
    record.responseDeadline,
    serverNow,
  );
  const live =
    undecided ||
    checkingPayment ||
    (accepted && decision.consultationId === null);
  // The latest time the attorney can respond: the earliest of the server's
  // response deadline, the price's validity and the held time's start.
  const respondBy =
    [record.responseDeadline, record.quoteValidUntil, record.slotStart]
      .filter((at): at is string => at !== null)
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
  const waitingRoom =
    record.path === "instant" &&
    view.displayState === "awaiting_attorney" &&
    respondBy !== null;
  // DEV-001 pass 3 (T0-1, N-C3, section 1.3): the server's clock reading for
  // the countdowns, the attorney's first name, and the payment-pending
  // state: the Request is not with the attorney until its payment is
  // checked, so the design's "Pay now to send your request" panel shows the
  // stored deadline the payment must beat.
  const first = firstNameOf(record.attorneyName);
  const payNow =
    payment !== null &&
    payment.payable &&
    !checkingPayment &&
    (view.displayState === "created" || view.displayState === "slot_held") &&
    record.responseDeadline !== null;
  // The Talk Now window runs from the payment check (the stored deadline
  // restarts then); the ring's window starts there.
  const windowStart = latest?.authorizedAt ?? record.createdAt;
  const meetDone = accepted && decision.consultationState === "completed";
  // DEV-001 (hosted E2E D1): the payment comes before the attorney sees the
  // Request: its step says so, or its latest attempt began before any
  // decision.
  const paymentFirst =
    payment?.step === "authorization_required" ||
    (latest !== null &&
      (decision === null ||
        decision.decidedAt === null ||
        Date.parse(latest.createdAt) < Date.parse(decision.decidedAt)));
  // DEV-001 release 6 staging fixes (CORRECTIONS-SPEC items 5 and 6): the
  // stored deadline is the payment's until the payment is checked (the
  // attorney's window starts then), and a Request not sent without an
  // authorization never left that phase.
  const authorized = latest !== null && latest.authorizedAt !== null;
  // DEV-001 release 6 staging fixes (P4; batch-1 gap b): while a scheduled
  // Request waits for its payment, the response window the attorney will
  // have and the latest it can end (under Model S, the model's latest
  // deadline; otherwise the held time's start less the pre-slot interval).
  const responsePreview =
    payNow && record.path === "scheduled"
      ? await resolveRequestResponsePreview(REQUEST_SOURCES, record.id)
      : null;
  const respondNoLaterThan =
    responsePreview === null
      ? null
      : (responsePreview.modelSLatest ??
        (responsePreview.preSlotSeconds !== null &&
        record.slotStart !== null &&
        Number.isFinite(Date.parse(record.slotStart))
          ? new Date(
              Date.parse(record.slotStart) -
                responsePreview.preSlotSeconds * 1000,
            ).toISOString()
          : null));
  // DEV-001 release 6 staging fixes (P4, 4.6): the attorney's zone for the
  // dual-zone time (null: the viewer's time alone).
  const attorneyZone =
    record.slotStart === null
      ? null
      : await resolveCounterpartZone(REQUEST_SOURCES, { requestId: record.id });
  // DEV-001 release 6 staging fixes (P3, REQ:282, 364): an accepted
  // Request's Consultation's time change (the status card while one is
  // pending, the requested change, and a move on the timeline).
  const changeRead =
    accepted && decision.consultationId !== null && record.path === "scheduled"
      ? await resolveTimeChangeView(
          CLIENT_TIME_CHANGE_SOURCES,
          decision.consultationId,
        )
      : null;
  const change =
    changeRead !== null && changeRead.status === "ready"
      ? changeRead.view
      : null;
  const changeWaiting =
    change !== null &&
    pendingChange(change, change.serverNow) &&
    change.to_start !== null;
  // DEV-001 release 6 staging fixes (P4 completion, 4.5): a paid Request not
  // sent because its time is no longer available says so (SPEC:263).
  const notSentReason =
    notSent && authorized
      ? await resolveNotSentReason(REQUEST_SOURCES, record.id)
      : null;
  const notSentNote = !authorized
    ? NOT_SENT_UNPAID_NOTE
    : notSentReason === "not_offered" || notSentReason === "no_length_fits"
      ? NOT_SENT_TIME_GONE_NOTE
      : NOT_SENT_PAID_NOTE;
  const paymentPhase =
    (paymentFirst &&
      (view.displayState === "created" || view.displayState === "slot_held")) ||
    (notSent && !authorized);
  // DEV-001 performance pass (display corrections): a Request that ended
  // (expired, declined, withdrawn, not sent or could not proceed) with an
  // attempt never authorized no longer waits for that authorization; its
  // stored deadline was the payment's.
  const requestEnded =
    notSent ||
    decision?.endedReason === "could_not_proceed" ||
    view.displayState === "expired" ||
    view.displayState === "declined" ||
    view.displayState === "cancelled";
  const unpaidEnded = requestEnded && !authorized;
  const deadlineLabel = paymentPhase
    ? "Complete payment by"
    : unpaidEnded && paymentFirst
      ? "Payment deadline"
      : "Response deadline";
  const paymentState =
    latest !== null && unpaidEnded && latest.state === "pending_authorization"
      ? PAYMENT_NOT_COMPLETED
      : latest === null
        ? null
        : PAYMENT_STATE_LABELS[latest.state];
  const aside = (
    <aside className="panel l-p22-24" aria-labelledby="request-attorney">
      <p className="lbl-sm">Request</p>
      <div className="stack l-g2 l-mt14">
        <span className="h4 l-fs16" id="request-attorney">
          {record.attorneyName ?? "Attorney not shown"}
        </span>
        <span className="xs subtle">{REQUEST_PATH_LABELS[record.path]}</span>
      </div>
      <div className="stack l-g10-mt16-pt14-bt1-solid-line">
        <Row label="Option">
          {record.durationMinutes === null
            ? modalityText(record.modality)
            : `${modalityText(record.modality)}, ${durationText(record.durationMinutes)}`}
        </Row>
        {record.slotStart === null || record.slotEnd === null ? null : (
          <Row label="Time">
            <DualZoneTime
              at={record.slotStart}
              otherZone={attorneyZone}
              otherName={first ?? "the attorney"}
              style="datetime"
            />
          </Row>
        )}
        <Row label="Requested">
          <LocalTime at={record.createdAt} style="day-time" />
        </Row>
        {/* Final retest: a withdrawn Request has no deadline to meet. */}
        {record.responseDeadline === null ||
        decision?.endedReason === "withdrawn" ? null : (
          <Row label={deadlineLabel}>
            <LocalTime at={record.responseDeadline} style="day-time" />
          </Row>
        )}
        {record.quoteValidUntil === null || requestEnded ? null : (
          <Row label="Price held until">
            <LocalTime at={record.quoteValidUntil} style="day-time" />
          </Row>
        )}
      </div>
      {amounts === null ? null : (
        <div
          className="stack l-g10-mt16-pt14-bt1-solid-line"
          aria-label="The price of this request"
        >
          <Row label="Attorney's price">
            {moneyText(amounts.listedPriceMinor, amounts.currency)}
          </Row>
          <Row label="Client fee">
            {moneyText(amounts.clientFeeMinor, amounts.currency)}
          </Row>
          <Row label="Other required fees">
            {moneyText(amounts.otherFeeMinor, amounts.currency)}
          </Row>
          <Row label="Total">
            {moneyText(amounts.totalMinor, amounts.currency)}
          </Row>
        </div>
      )}
      <p className="xs subtle l-mt14">
        <LocalZoneLabel />. {SERVER_TIME_DECIDES_NOTE}
      </p>
    </aside>
  );
  return (
    <StatusLayout session={shell.session} aside={aside}>
      <LiveRefresh seconds={10} active={live} />
      {record.path === "instant" ? (
        <NavigateWhenReady
          to={
            accepted && decision.consultationId !== null
              ? clientConsultationPathFor(decision.consultationId)
              : null
          }
        />
      ) : null}
      <Stepper
        steps={[
          { label: "Choose", state: "done" },
          { label: "Review", state: "done" },
          {
            label: "Attorney responds",
            state: decision?.decidedAt ? "done" : undecided ? "cur" : "todo",
          },
          {
            label: "Meet",
            state: meetDone ? "done" : accepted ? "cur" : "todo",
          },
        ]}
      />
      {waitingRoom ? (
        <p className="lbl-sm rz-rq-wait">Talk Now waiting room</p>
      ) : null}
      <div className="row l-g8">
        <ClientPill tone={state.tone}>{state.label}</ClientPill>
      </div>
      {/* DEV-001 release 6 (pass 18d): while the attorney decides, the
          heading says the request was sent and by when they respond. */}
      <h1 className="h2 l-fs34-mt16-mw640" id="request-title">
        {undecided &&
        respondBy !== null &&
        view.displayState === "awaiting_attorney" ? (
          <>
            {`Sent — ${record.attorneyName ?? "the attorney"} will respond by `}
            {record.path === "instant" ? (
              <LocalTime at={respondBy} style="time" />
            ) : (
              <>
                <LocalTime at={respondBy} style="day-time" />
                {/* DEV-001 release 6 staging fixes (P4, 4.5). */}
                {" (your time)."}
              </>
            )}
          </>
        ) : (
          "Your request"
        )}
      </h1>
      {notSent ? (
        <Text>{notSentNote}</Text>
      ) : view.displayState === "expired" ? (
        <Text>{EXPIRED_NOTE}</Text>
      ) : null}
      {payNow && record.responseDeadline !== null ? (
        <DeadlinePanel
          id="pay-now"
          tone="late"
          title="Complete payment to send your request"
          countdownLabel="Time left"
          deadline={record.responseDeadline}
          serverNow={serverNow}
          windowStart={record.createdAt}
          untilStyle="day-time"
          sub={
            record.path === "instant" ? (
              <>
                {`${first ?? "The attorney"} sees your request only after your payment is checked. Complete payment by `}
                <LocalTime at={record.responseDeadline} style="time" />
                {"; then they have a few minutes to respond."}
              </>
            ) : (
              <>
                {/* DEV-001 release 6 staging fixes (CORRECTIONS-SPEC
                    item 5): two phases; the attorney's window starts when
                    the payment is checked, so its end is not known yet. */}
                {`${first ?? "The attorney"} sees your request only after your payment is checked. Complete payment by `}
                <LocalTime at={record.responseDeadline} style="day-time" />
                {responsePreview === null ? (
                  "; then they have their response time, ending before your consultation time. You’ll see the exact deadline once your payment is checked."
                ) : (
                  // DEV-001 release 6 staging fixes (P4; batch-1 gap b).
                  <>
                    {`; then they have up to ${responseWindowText(responsePreview.responseWindowSeconds)} to respond`}
                    {respondNoLaterThan === null ? (
                      ", ending before your consultation time."
                    ) : (
                      <>
                        {", ending no later than "}
                        <LocalTime at={respondNoLaterThan} style="day-time" />
                        {" (your time)."}
                      </>
                    )}
                    {
                      " You’ll see the exact deadline once your payment is checked."
                    }
                  </>
                )}
              </>
            )
          }
        >
          <AuthorizePaymentForm
            requestId={record.id}
            label={
              latest?.state === "pending_authorization"
                ? CONTINUE_LABEL
                : "Complete payment"
            }
          />
        </DeadlinePanel>
      ) : null}
      {undecided &&
      respondBy !== null &&
      view.displayState === "awaiting_attorney" ? (
        <div className="rz-rq-countdown">
          {waitingRoom ? (
            <CountdownRing
              from={windowStart}
              until={respondBy}
              fallback="—"
              serverNow={serverNow}
            />
          ) : null}
          {record.path === "instant" ? (
            <p className="body">
              {`Sent — ${first ?? "the attorney"} will respond by `}
              <LocalTime at={respondBy} style="time" />
              {" (your time). This page updates on its own."}
            </p>
          ) : (
            <p className="body">
              {"Your time is held until "}
              <LocalTime at={respondBy} style="day-time" />
              {` while ${first ?? "the attorney"} reviews your request (`}
              <Countdown
                until={respondBy}
                fallback="time left shown in a moment"
                ended="the time to respond has passed"
                serverNow={serverNow}
              />
              {
                // DEV-001 release 6 staging fixes (P4, 4.5; the reference
                // MAIN:4258): what happens if they decline or do not
                // respond, the bank clause only when a payment was
                // authorized before their decision.
                ` left). It\u2019s confirmed only if they accept. If ${first ?? "the attorney"} declines or doesn\u2019t respond by then, the request closes, nothing is booked and the held time is released${authorized ? ", and we ask your bank to release the payment hold" : ""}. This page updates on its own.`
              }
            </p>
          )}
        </div>
      ) : null}
      {checkingPayment ? (
        <p className="sm rz-rq-checking" role="status">
          Checking your payment… This page updates on its own.
        </p>
      ) : null}
      {decision !== null && decision.state === "accepted" ? (
        <div className="stack l-g10">
          <h2 className="h4">Consultation</h2>
          {decision.consultationState === null ? (
            <Text>{DECISION_CONSULTATION_PENDING}</Text>
          ) : (
            <>
              <Text>{DECISION_ACCEPTED}</Text>
              <Row label="Status">
                {CONSULTATION_STATE_TEXT[decision.consultationState]}
              </Row>
              {decision.bookingStart === null ||
              decision.bookingEnd === null ? null : (
                <Row label="Time">
                  <LocalTime at={decision.bookingStart} style="datetime" />
                </Row>
              )}
              {changeWaiting && change !== null && change.to_start !== null ? (
                <>
                  <div
                    className="stack l-g8 rz-time-change"
                    aria-labelledby="request-time-change"
                  >
                    <div className="row l-g8">
                      <ClientPill tone="success">{PILL_CONFIRMED}</ClientPill>
                      <ClientPill tone="warning">
                        {TAG_TIME_CHANGE_REQUESTED}
                      </ClientPill>
                    </div>
                    <p className="sm b" id="request-time-change">
                      {PENDING_TITLE}
                    </p>
                    <p className="xs subtle">{pendingSub(first)}</p>
                  </div>
                  <Row label={REQUESTED_CHANGE_TERM}>
                    <DualZoneTime
                      at={change.to_start}
                      otherZone={attorneyZone}
                      otherName={first ?? "the attorney"}
                      style="datetime"
                    />
                    {` · ${waitingFor(first)}`}
                  </Row>
                </>
              ) : null}
              {decision.consultationId === null ? null : (
                <div className="row l-g10-mt24-fwrwrap">
                  <AppLink
                    className="btn btn-ink"
                    href={clientConsultationPathFor(decision.consultationId)}
                  >
                    {changeWaiting
                      ? VIEW_CONSULTATION
                      : "Go to your consultation"}
                  </AppLink>
                </div>
              )}
            </>
          )}
        </div>
      ) : null}
      {decision !== null &&
      (decision.endedReason === "declined" ||
        decision.endedReason === "could_not_proceed") ? (
        <div className="stack l-g10">
          <Text>
            {decision.endedReason === "declined"
              ? DECISION_DECLINED
              : DECISION_COULD_NOT_PROCEED}
          </Text>
          <div className="row l-g10-fwrwrap">
            <AppLink
              className="btn btn-line"
              href={`/client/intakes/${decision.intakeId}`}
            >
              {SELECT_AGAIN_LABEL}
            </AppLink>
          </div>
        </div>
      ) : null}
      {/* DEV-001: a Request that ended without a decision to choose again
          from (withdrawn, expired, not sent) says what to do next, as a
          declined one does, instead of leaving the client at a dead end. */}
      {requestEnded &&
      !accepted &&
      !(
        decision !== null &&
        (decision.endedReason === "declined" ||
          decision.endedReason === "could_not_proceed")
      ) ? (
        <div className="row l-g10-fwrwrap">
          <AppLink className="btn btn-ink" href="/find-an-attorney">
            Find an attorney
          </AppLink>
        </div>
      ) : null}
      {record.message === null ? null : (
        <div className="stack l-g4">
          <h2 className="h4">{YOUR_MESSAGE}</h2>
          {record.message.split("\n").map((line, index) => (
            <Text key={index}>{line === "" ? "\u00a0" : line}</Text>
          ))}
        </div>
      )}
      {payment !== null &&
      payment.step === "not_applicable" &&
      latest === null ? null : (
        <div className="stack l-g10 l-pt12-bt1-solid-line">
          <h2 className="h4">Payment</h2>
          {payment === null ? (
            <Alert tone="error" title="Payment status unavailable" role="alert">
              The payment status could not be shown right now. Please try again
              later.
            </Alert>
          ) : (
            <>
              <Text>{PAYMENT_STEP_TEXT[payment.step]}</Text>
              {latest === null ? null : (
                <div className="stack l-g10" aria-label="Latest payment">
                  <Row label="Status">
                    <ClientPill
                      tone={
                        (paymentState ?? PAYMENT_STATE_LABELS[latest.state])
                          .tone
                      }
                    >
                      {
                        (paymentState ?? PAYMENT_STATE_LABELS[latest.state])
                          .label
                      }
                    </ClientPill>
                  </Row>
                  <Row label="Started">
                    <LocalTime at={latest.createdAt} style="day-time" />
                  </Row>
                  {latest.authorizedAt === null ? null : (
                    <Row label="Authorized">
                      <LocalTime at={latest.authorizedAt} style="day-time" />
                    </Row>
                  )}
                  {paymentLines.length === 0 ? null : (
                    <div className="stack l-g4">
                      {paymentLines.map((line) => (
                        <p className="sm" key={line}>
                          {line}
                        </p>
                      ))}
                    </div>
                  )}
                  <div className="row l-g10-fwrwrap">
                    <AppLink
                      className="btn btn-line btn-sm"
                      href={`/client/payments/${latest.id}`}
                    >
                      View payment receipt
                    </AppLink>
                  </div>
                </div>
              )}
              {payment.payable && !payNow ? (
                <AuthorizePaymentForm
                  requestId={record.id}
                  label={
                    latest?.state === "pending_authorization"
                      ? CONTINUE_LABEL
                      : AUTHORIZE_LABEL
                  }
                />
              ) : null}
              <p className="xs subtle">{PAYMENT_STATUS_NOTE}</p>
            </>
          )}
        </div>
      )}
      {view.withdrawable ? (
        <WithdrawRequestForm
          requestId={record.id}
          attorneyFirstName={first}
          consultationHref={
            decision !== null && decision.consultationId !== null
              ? clientConsultationPathFor(decision.consultationId)
              : "/client/consultations"
          }
        />
      ) : null}
      <Timeline
        items={[
          // DEV-001 (hosted E2E D1): when the payment is authorized before
          // the attorney decides, the Request reaches the attorney only once
          // its payment is checked; until then it is only started.
          ...(paymentFirst
            ? [
                { title: "Request started", at: record.createdAt },
                {
                  title: "Payment authorization recorded",
                  at: latest?.authorizedAt ?? null,
                },
                // DEV-001 release 6 staging fixes (F16, CORRECTIONS-SPEC
                // item 6): a Request not sent never reached the attorney.
                ...(notSent
                  ? []
                  : [
                      {
                        title: "Request sent to the attorney",
                        at: latest?.authorizedAt ?? null,
                      },
                    ]),
              ]
            : [
                { title: "Request sent", at: record.createdAt },
                ...(latest === null
                  ? []
                  : [
                      {
                        title: "Payment authorization recorded",
                        at: latest.authorizedAt,
                      },
                    ]),
              ]),
          // DEV-001 release 6 staging fixes (F16): a Request that ended
          // without a decision says how it ended, never "Not yet"; one that
          // never reached the attorney (an unpaid lapse, or ended not sent
          // at the payment check) says it was not sent, never that the
          // attorney didn't respond.
          notSent
            ? {
                title: "Your request wasn’t sent",
                at: null,
                note: authorized ? "Not sent" : "Payment not completed",
              }
            : decision?.endedReason === "expired"
              ? {
                  title: "The attorney didn’t respond in time",
                  at: null,
                  note: "The request expired",
                }
              : decision?.endedReason === "withdrawn"
                ? {
                    title: "You withdrew the request",
                    at: null,
                    note: "Withdrawn",
                  }
                : decision?.endedReason === "could_not_proceed"
                  ? {
                      title: "The request couldn’t go ahead",
                      at: null,
                      note: "Ended",
                    }
                  : {
                      title:
                        decision?.endedReason === "declined"
                          ? "The attorney declined"
                          : accepted
                            ? "The attorney accepted"
                            : "The attorney responds",
                      at: decision?.decidedAt ?? null,
                    },
          ...(accepted && decision.bookingStart !== null
            ? [{ title: "Consultation time", at: decision.bookingStart }]
            : []),
          // DEV-001 release 6 staging fixes (P3, MAIN:2990, 4309): an
          // accepted move, with the time it was moved from.
          ...(change !== null &&
          change.moved_at !== null &&
          change.moved_from_start !== null
            ? [
                {
                  title: TIMELINE_MOVED,
                  at: change.moved_at,
                  detail: (
                    <>
                      {`${TIMELINE_WAS} `}
                      <LocalTime
                        at={change.moved_from_start}
                        style="day-time"
                      />
                    </>
                  ),
                },
              ]
            : []),
          // DEV-001 release 6 staging fixes (P3, CLI:697).
          ...(accepted && decision.consultationState === "cancelled"
            ? [{ title: TIMELINE_CANCELLED, at: null, done: true, note: "" }]
            : []),
        ]}
      />
    </StatusLayout>
  );
}
