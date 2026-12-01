// Reviewing and requesting a consultation (MVP-001 S6; MBS sections 11 and
// 18.6).
//
// Rendered on the server for every request. The only request values read are
// the page's own query values (the Referral, the chosen option and, for a
// scheduled Request, the chosen start time), which the consultation request
// use case checks on the server; a malformed or unknown Referral, and another
// client's, is not found. The verified client sees the attorney and the path
// they chose, the options the database prices now (none while no attorney
// price source is adopted: the page then says that pricing is not yet
// available), for a scheduled Request the open start times the database
// derives, and the database's own quote for a complete choice. Choosing is a
// plain first-party GET of this page; confirming posts to the request action,
// and the database decides everything again. MVP-001 S6 PS-A3: the options
// are the attorney's current offers the database prices now, and the
// confirmation offers the optional message with the maximum the database
// reports (or says that no message can be added). Times are shown in the
// viewer's zone (UTC before the browser names it); the server decides every
// expiry. Nothing here ranks or recommends an attorney,
// and nothing shows a price the database did not derive.
//
// DEV-001: the owner's UI/UX design, Review and send: the progress steps,
// the attorney and consultation panel with the choice forms beside the price
// panel, which holds the confirmation form. The choice forms, the
// confirmation and every read are unchanged.
//
// DEV-001 pass 10 (PASS3 N-C12, C-PROF-1): the start times in the design's
// month calendar and day column, and the date the profile chose (the "day"
// value, a view of the start times only).

import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  optionValueOf,
  requestReviewPathFor,
  resolveReviewMatter,
  requestReviewQueryOf,
  resolveRequestReview,
  reviewDayOf,
} from "../../../../src/application/consultation-request.ts";
import {
  getShellView,
  type ShellView,
} from "../../../../src/application/shell.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../../src/infrastructure/identity/server-session-source.ts";
import { logRequestEvent } from "../../../../src/infrastructure/observability/request-log.ts";
import { REQUEST_SOURCES } from "../../../../src/infrastructure/requests/consultation-request-adapter.ts";
import { ModalityIcon } from "../../../../src/presentation/client-account.tsx";
import {
  Alert,
  AppLink,
  Button,
  Choice,
  Cluster,
  FieldGroup,
  Stack,
  Text,
} from "../../../../src/presentation/design-system.tsx";
import {
  ALREADY_REQUESTED,
  CHOOSE_OPTION,
  CHOOSE_TIME,
  durationText,
  INVALID_CHOICE,
  modalityText,
  moneyText,
  NO_TIMES,
  NOT_REQUESTABLE,
  PRICING_NOT_AVAILABLE,
  QUOTE_NOTE,
  quoteStatusText,
  REQUEST_PATH_LABELS,
  REVIEW_NOTE,
  SERVER_TIME_DECIDES_NOTE,
  utcText,
  validityText,
} from "../../../../src/presentation/request-labels.ts";
import { ChoiceForm } from "../../../../src/presentation/choice-form.tsx";
import { firstNameOf } from "../../../../src/presentation/consultation-labels.ts";
import {
  LocalTime,
  LocalZoneLabel,
} from "../../../../src/presentation/local-time.tsx";
import { SitePage } from "../../../../src/presentation/site-chrome.tsx";
import { SlotCalendar } from "../../../../src/presentation/slot-calendar.tsx";
import { signOut } from "../../../sign-in/actions.ts";
import { ConfirmRequestForm } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Request a consultation",
  robots: { index: false, follow: false },
};

type QueryValue = string | string[] | undefined;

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

const BACK = (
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
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="row between l-g10">
      <span className="sm muted">{label}</span>
      <span className="sm num l-fw600">{children}</span>
    </div>
  );
}

// DEV-001 pass 3: the attorney's first name for the design's sentences.
function firstOf(name: string | null): string {
  return firstNameOf(name) ?? "The attorney";
}

// DEV-001 (journey fixes): the review page's own address for one option,
// rebuilt from checked values.
function reviewPathWith(referralId: string, option: string): string {
  return `${requestReviewPathFor(referralId)}&option=${encodeURIComponent(option)}`;
}

export default async function RequestReviewPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly referral?: QueryValue;
    readonly option?: QueryValue;
    readonly slot?: QueryValue;
    // DEV-001 pass 10: the date the profile chose.
    readonly day?: QueryValue;
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  // DEV-001 (journey fixes, D1/L5): opened without a selection (the old
  // "Help me find an attorney" address), the guided start is the Legal
  // matters page.
  const query = requestReviewQueryOf(await searchParams);
  if (query.referralId === null) {
    redirect("/client/intakes");
  }
  const view = await resolveRequestReview(REQUEST_SOURCES, query);
  if (view.status === "not-found") {
    notFound();
  }
  // DEV-001 pass 10 (C-PROF-1): the date the profile chose, if any, which
  // only opens the slot calendar on that date.
  const day = reviewDayOf(await searchParams);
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
        {BACK}
      </RequestFrame>
    );
  }
  if (view.status === "not-requestable") {
    return (
      <RequestFrame session={shell.session} title="Request unavailable">
        <Text>{NOT_REQUESTABLE}</Text>
        {BACK}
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
        {BACK}
      </RequestFrame>
    );
  }
  // DEV-001 pass 3 (C-REQ-3): the client's own legal matter for this
  // Referral (the review is shown without it when it cannot be read).
  const matter = await resolveReviewMatter(REQUEST_SOURCES, view.referralId);
  const quote = view.choice === "complete" ? view.quote : null;
  const option = view.option;
  // DEV-001 (journey fixes, C-REQ-2): with a single option it is chosen
  // already.
  if (
    option === null &&
    view.choice !== "invalid" &&
    view.options.length === 1
  ) {
    redirect(reviewPathWith(view.referralId, optionValueOf(view.options[0])));
  }
  return (
    <SitePage session={shell.session} signOut={signOut}>
      <div className="wrap m4-rq l-pt32-pb88-mw1200">
        {BACK}
        <div className="row between l-mt14-aiflex-end">
          <h1 className="h2 l-fs38">Review and send</h1>
          {STEPS}
        </div>
        <div className="m4-g2 l-dgrid-colsmm0-1fr-360-g28-mt24-aistart">
          <div className="stack l-g16">
            <section
              className="panel l-p24-26"
              aria-labelledby="request-review-who"
            >
              <p className="h4 l-fs16" id="request-review-who">
                Attorney and consultation
              </p>
              <div className="stack l-g2 l-mt16">
                <span className="h4 l-fs18">
                  {view.attorneyName ?? "Not shown"}
                </span>
              </div>
              <div className="m4-g4 l-dgrid-colsrp4-mm0-1fr-g16-mt20-pt1-94ceda">
                <Fact label="Request">{REQUEST_PATH_LABELS[view.path]}</Fact>
                <Fact label="Length">
                  {option === null
                    ? "Not chosen yet"
                    : durationText(option.durationMinutes)}
                </Fact>
                <Fact label="Type">
                  {option === null ? (
                    "Not chosen yet"
                  ) : (
                    <span className="cux-ty l-dflex">
                      <ModalityIcon modality={option.modality} />
                      <span>{modalityText(option.modality)}</span>
                    </span>
                  )}
                </Fact>
                <Fact label="When">
                  {view.slotStart === null ? (
                    REQUEST_PATH_LABELS[view.path]
                  ) : (
                    <LocalTime at={view.slotStart} style="day-time" />
                  )}
                </Fact>
              </div>
              <p className="xs subtle l-mt14">{REVIEW_NOTE}</p>
            </section>
            {matter === null ? null : (
              <section
                className="panel l-p24-26"
                aria-labelledby="request-review-matter"
              >
                <p className="h4 l-fs16" id="request-review-matter">
                  Your legal matter
                </p>
                <p className="sm l-mt10">
                  {matter.practiceArea ?? "Practice area not chosen"}
                </p>
                <p className="l-mt10">
                  <AppLink
                    className="link sm"
                    href={`/client/intakes/${matter.intakeId}`}
                  >
                    See what you told us
                  </AppLink>
                </p>
              </section>
            )}
            <section
              className="panel l-p24-26 rz-rq-panel"
              aria-label="Choose the consultation"
            >
              {view.options.length === 0 ? (
                <Text>{PRICING_NOT_AVAILABLE}</Text>
              ) : (
                <>
                  {view.choice === "invalid" ? (
                    <Alert tone="warning" title="Choose again">
                      {INVALID_CHOICE}
                    </Alert>
                  ) : null}
                  <ChoiceForm action="/client/requests/new">
                    <input
                      type="hidden"
                      name="referral"
                      value={view.referralId}
                    />
                    <Stack>
                      <FieldGroup
                        legend="Consultation option"
                        hint={CHOOSE_OPTION}
                      >
                        {view.options.map((choice) => (
                          <Choice
                            key={optionValueOf(choice)}
                            type="radio"
                            name="option"
                            value={optionValueOf(choice)}
                            required
                            defaultChecked={
                              option !== null &&
                              optionValueOf(option) === optionValueOf(choice)
                            }
                            label={`${modalityText(choice.modality)}, ${durationText(choice.durationMinutes)}`}
                          />
                        ))}
                      </FieldGroup>
                      <Cluster>
                        <Button variant="secondary" type="submit">
                          Choose this option
                        </Button>
                      </Cluster>
                    </Stack>
                  </ChoiceForm>
                  {view.path === "scheduled" && option !== null ? (
                    view.slotStarts.length === 0 ? (
                      <Text>{NO_TIMES}</Text>
                    ) : (
                      <ChoiceForm action="/client/requests/new">
                        <input
                          type="hidden"
                          name="referral"
                          value={view.referralId}
                        />
                        <input
                          type="hidden"
                          name="option"
                          value={optionValueOf(option)}
                        />
                        <Stack>
                          {/* DEV-001 pass 10 (PASS3 N-C12, C-PROF-2;
                              Profile.dc.html 135-175): the same start times
                              as the design's month calendar and day column,
                              grouped by the viewer's day; the field is still
                              "slot", one radio per start. */}
                          <FieldGroup legend="Start time" hint={CHOOSE_TIME}>
                            <SlotCalendar
                              heading="Date and time"
                              slots={view.slotStarts}
                              selected={view.slotStart}
                              initialDay={day}
                              dayForm="request-review-days"
                            />
                          </FieldGroup>
                          <Cluster>
                            <Button variant="secondary" type="submit">
                              Choose this time
                            </Button>
                          </Cluster>
                        </Stack>
                      </ChoiceForm>
                    )
                  ) : null}
                </>
              )}
            </section>
          </div>
          <aside
            className="panel l-p24-possticky-t20"
            aria-labelledby="request-review-price"
          >
            <p className="h4 l-fs16" id="request-review-price">
              Price
            </p>
            {quote !== null && option !== null && quote.status === "priced" ? (
              <>
                <div className="stack l-g10-mt14">
                  <PriceRow
                    label={`Attorney's price · ${durationText(option.durationMinutes)}`}
                  >
                    {moneyText(quote.listedPriceMinor, quote.currency)}
                  </PriceRow>
                  <PriceRow label="Client fee">
                    {moneyText(quote.clientFeeMinor, quote.currency)}
                  </PriceRow>
                  <PriceRow label="Other required fees">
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
                    {validityText(quote.validitySeconds)} after you confirm.
                  </span>
                  <span className="xs subtle">
                    <LocalZoneLabel />. {SERVER_TIME_DECIDES_NOTE}
                  </span>
                </div>
                <div className="stack l-g10-mt18-p14-r12-bgpaper">
                  {/* DEV-001 pass 3 (N-C2, section 1.1): what happens when
                      the client sends, without a fixed time (the deadline
                      shown after sending is the stored one). */}
                  <span className="xs subtle">
                    {view.path === "instant"
                      ? `When you send, you go straight to payment. ${firstOf(view.attorneyName)} sees your request once your payment is checked, and then has a few minutes to respond.`
                      : `When you send, you go straight to payment. The time you choose is held while ${firstNameOf(view.attorneyName) ?? "the attorney"} reviews your request. It’s confirmed only if they accept.`}{" "}
                    {view.path === "instant" ? null : (
                      <span className="ph">[Hold period — per policy]</span>
                    )}
                  </span>
                </div>
                <div className="l-mt16">
                  <ConfirmRequestForm
                    referralId={view.referralId}
                    path={view.path}
                    modality={option.modality}
                    durationMinutes={option.durationMinutes}
                    slotStart={view.slotStart}
                    messageMaximum={view.messageMaximum}
                  />
                </div>
              </>
            ) : (
              <p className="sm muted l-mt14">
                {view.options.length === 0
                  ? PRICING_NOT_AVAILABLE
                  : option === null
                    ? CHOOSE_OPTION
                    : quote === null
                      ? CHOOSE_TIME
                      : quote.status === "priced"
                        ? null
                        : quoteStatusText(quote.status)}
              </p>
            )}
          </aside>
        </div>
      </div>
    </SitePage>
  );
}
