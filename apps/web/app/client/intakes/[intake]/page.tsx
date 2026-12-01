// Protected client Intake page (P5-001).
//
// Rendered on the server for every request. The trusted server session, the
// trusted client principal source and the Security Shell decide access; the
// Intake is read only when it belongs to the verified client, through the
// request's own session under the database's row policies. The route segment
// only names which of the client's own Intakes to show; the one query value
// read, questions=current, only asks to show the current question version
// instead of the draft's own, which the server allows only when the draft's
// version is older. Questions, choices and limits come from the published
// question-set version; earlier saved versions are never changed. An
// unavailable Intake also writes one log line with no client or Intake data.
// MVP-001 S3: the optional voice memo section is decided on the server for
// the same Intake: the saved memo (played through a short-lived link the
// server issues after authorizing it), the recorder while the Intake is a
// draft and the configured limit is set, or why no memo can be added.
// MVP-001 S3 part 2: the page also shows the routing category as the
// client's own choice (an unresolved one as unresolved), the AI suggestions
// presented on the Intake with their decisions (a draft can ask for one and
// confirm or dismiss each; a confirmed one is filled in on the form until
// the client saves), and, after submission or expiry, the post-submission
// changes the client may ask about, which the server answers as not yet
// available.
// MVP-001 S5: the page also lists the Intake's attorney selections (Referral
// attempts) as the database reports them for the client's own Intake, and,
// while the Intake is submitted or active, offers the public directory to
// select an attorney. A recorded outcome is shown only as recorded: the
// outcome taxonomy is gated configuration, so no outcome wording is shown.
// MVP-001 S6: each attempt also shows the state of the Request made from it
// (expired when the server reports its deadline passed) with a link to it,
// or, while a Request can still be made from it, a link to the request
// review.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  resolveIntake,
  type JurisdictionStatement,
  type QuestionView,
  type RoutingCategory,
  type SuggestionView,
} from "../../../../src/application/client-intake.ts";
import {
  requestPathFor,
  requestReviewPathFor,
  resolveIntakeRequests,
  type IntakeRequestsView,
} from "../../../../src/application/consultation-request.ts";
import {
  discoveryQueryOf,
  resolveDirectory,
  resolveIntakeReferrals,
  type IntakeReferralsView,
} from "../../../../src/application/discovery.ts";
import {
  intakeChoiceOf,
  intakeContinuationOf,
  NO_BOOKING_CHOICE,
  selectionPathWith,
  type IntakeContinuationValues,
} from "../../../../src/application/sign-in-continuation.ts";
import {
  getShellView,
  type ShellView,
} from "../../../../src/application/shell.ts";
import {
  resolveVoiceMemo,
  type VoiceMemoView,
} from "../../../../src/application/voice-memo.ts";
import { CLIENT_INTAKE_SOURCES } from "../../../../src/infrastructure/client/client-intake-adapter.ts";
import { DISCOVERY_SOURCES } from "../../../../src/infrastructure/discovery/discovery-adapter.ts";
import { logRequestEvent } from "../../../../src/infrastructure/observability/request-log.ts";
import { REQUEST_SOURCES } from "../../../../src/infrastructure/requests/consultation-request-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../../src/infrastructure/identity/server-session-source.ts";
import { VOICE_MEMO_SOURCES } from "../../../../src/infrastructure/resources/protected-resource-adapter.ts";
import {
  ClientAccount,
  ClientGate,
  ClientPill,
} from "../../../../src/presentation/client-account.tsx";
import {
  Alert,
  AppLink,
  ButtonLink,
  Cluster,
  Heading,
  Stack,
  Table,
  Text,
} from "../../../../src/presentation/design-system.tsx";
import {
  AI_SUGGESTION_NOTE,
  CHANGE_NOTE,
  INTAKE_STATE_LABELS,
  jurisdictionSuggestion,
  PRACTICE_AREA_NOT_SURE_SUMMARY,
  PREFILL_NOTE,
  routingText,
  SUGGESTION_NOTE,
  SUGGESTION_STATUS_LABELS,
  suggestionText,
} from "../../../../src/presentation/client-intake-labels.ts";
import {
  ATTEMPT_PATH_LABELS,
  ATTEMPTS_NOTE,
  NO_ATTEMPTS,
  NO_OUTCOME,
  OUTCOME_RECORDED,
} from "../../../../src/presentation/discovery-labels.ts";
import { REQUEST_STATE_LABELS } from "../../../../src/presentation/request-labels.ts";
import { SitePage } from "../../../../src/presentation/site-chrome.tsx";
import { VOICE_MEMO_NOT_CONFIGURED } from "../../../../src/presentation/voice-memo-labels.ts";
import { signOut } from "../../../sign-in/actions.ts";
import {
  CloseIntakeForm,
  IntakeChangeForm,
  IntakeForm,
  SubmitIntakeForm,
  SuggestionDecisionForms,
  SuggestionRequestForm,
  VoiceMemoPlayer,
  VoiceMemoRecorder,
} from "./forms.tsx";
import { LocalTime } from "../../../../src/presentation/local-time.tsx";

export const metadata: Metadata = {
  title: "Your legal matter",
  robots: { index: false, follow: false },
};

// DEV-001: the owner's UI/UX design, the client account's legal matter: the
// account navigation, the way back to the list, and the matter's card.
function IntakeFrame({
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
      <ClientAccount area="matters" heading={title}>
        {ALL_MATTERS}
        <section
          className="cx-card cx-pad rz-cx-panel l-mt12"
          aria-label="Legal matter"
        >
          {children}
        </section>
      </ClientAccount>
    </SitePage>
  );
}

const ALL_MATTERS = (
  <AppLink className="link sm" href="/client/intakes">
    ← All legal matters
  </AppLink>
);

// The saved answer to one question, in ordinary words.
function answerText(question: QuestionView): string {
  if (question.kind === "jurisdictions") {
    return question.answerLabels.length === 0
      ? "Not answered"
      : question.answerLabels.join(", ");
  }
  if (question.kind === "practice_area" && question.value === "not_sure") {
    return PRACTICE_AREA_NOT_SURE_SUMMARY;
  }
  return question.answerLabel ?? "Not answered";
}

function VoiceMemoSection({ view }: { readonly view: VoiceMemoView }) {
  if (view.status !== "ready") {
    return view.status === "unavailable" ? (
      <Alert tone="error" title="Voice memo unavailable" role="alert">
        The voice memo section could not be shown right now. Please try again
        later.
      </Alert>
    ) : null;
  }
  const { memo, recording } = view;
  return (
    <Stack>
      <Heading as="h2" size="md">
        Voice memo (optional)
      </Heading>
      {memo === null ? null : (
        <>
          <Text>
            {memo.durationSeconds === null
              ? "Your voice memo is saved with this legal matter."
              : `Your voice memo of ${memo.durationSeconds} seconds is saved with this legal matter.`}
          </Text>
          <VoiceMemoPlayer resourceId={memo.resourceId} />
        </>
      )}
      {recording.kind === "open" ? (
        <VoiceMemoRecorder
          intakeId={view.intakeId}
          maxSeconds={recording.maxSeconds}
        />
      ) : null}
      {recording.kind === "not-configured" ? (
        <Text tone="muted">{VOICE_MEMO_NOT_CONFIGURED}</Text>
      ) : null}
      {recording.kind === "not-editable" && memo === null ? (
        <Text tone="muted">No voice memo was added to this legal matter.</Text>
      ) : null}
    </Stack>
  );
}

// MVP-001 S5: the Intake's attorney selections, in order, and the way to the
// directory while the Intake can still be used.
function ReferralSection({
  view,
  requests,
  directoryHref,
}: {
  readonly view: IntakeReferralsView;
  readonly requests: IntakeRequestsView;
  // DEV-001: the directory filtered for this matter, when it could be built.
  readonly directoryHref: string;
}) {
  if (view.status !== "ready") {
    return view.status === "unavailable" ? (
      <Alert tone="error" title="Attorney selections unavailable" role="alert">
        Your attorney selections could not be shown right now. Please try again
        later.
      </Alert>
    ) : null;
  }
  if (view.attempts.length === 0 && !view.canSelect) {
    return null;
  }
  return (
    <Stack>
      <Heading as="h2" size="md">
        Attorney selections
      </Heading>
      <Text tone="muted">{ATTEMPTS_NOTE}</Text>
      {view.attempts.length === 0 ? (
        <Text>{NO_ATTEMPTS}</Text>
      ) : (
        <Table id="client-intake-referrals" caption="Your attorney selections">
          <thead>
            <tr>
              <th scope="col">Selection</th>
              <th scope="col">Attorney</th>
              <th scope="col">How soon</th>
              <th scope="col">Selected</th>
              <th scope="col">Outcome</th>
              <th scope="col">Request</th>
            </tr>
          </thead>
          <tbody>
            {view.attempts.map((attempt) => (
              <tr key={attempt.ordinal}>
                <th scope="row">{attempt.ordinal}</th>
                <td>{attempt.attorneyName ?? "Not shown"}</td>
                <td>
                  {attempt.path === null
                    ? "Not shown"
                    : ATTEMPT_PATH_LABELS[attempt.path]}
                </td>
                <td>
                  <LocalTime at={attempt.createdAt} style="day-time" />
                </td>
                <td>
                  {attempt.outcomeRecorded ? OUTCOME_RECORDED : NO_OUTCOME}
                </td>
                <td>
                  <AttemptRequest
                    requests={requests}
                    ordinal={attempt.ordinal}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {view.canSelect ? (
        <Cluster>
          <ButtonLink variant="secondary" href={directoryHref}>
            Find an attorney
          </ButtonLink>
        </Cluster>
      ) : null}
    </Stack>
  );
}

// MVP-001 S6: the Request made from one attempt (its state and a link), the
// way to request one while that is still possible, or nothing.
function AttemptRequest({
  requests,
  ordinal,
}: {
  readonly requests: IntakeRequestsView;
  readonly ordinal: number;
}) {
  if (requests.status !== "ready") {
    return <>Not shown</>;
  }
  const entry = requests.attempts.find((item) => item.ordinal === ordinal);
  if (entry === undefined) {
    return <>Not shown</>;
  }
  if (entry.requestId !== null && entry.displayState !== null) {
    return (
      <ButtonLink variant="tertiary" href={requestPathFor(entry.requestId)}>
        {REQUEST_STATE_LABELS[entry.displayState].label}
      </ButtonLink>
    );
  }
  if (entry.requestable) {
    return (
      <ButtonLink
        variant="tertiary"
        href={requestReviewPathFor(entry.referralId)}
      >
        Request a consultation
      </ButtonLink>
    );
  }
  return <>No request</>;
}

// MVP-001 S3 part 2: the presented suggestions, newest first, each with its
// decision; an undecided one of a draft offers the two decision forms.
function SuggestionList({
  intakeId,
  suggestions,
}: {
  readonly intakeId: string;
  readonly suggestions: readonly SuggestionView[];
}) {
  if (suggestions.length === 0) {
    return null;
  }
  return (
    <Stack>
      {suggestions.map((suggestion) => {
        const status = SUGGESTION_STATUS_LABELS[suggestion.status];
        return (
          <Stack key={suggestion.id}>
            <Cluster>
              <ClientPill tone={status.tone}>{status.label}</ClientPill>
              {suggestion.current ? null : (
                <Text tone="muted">Made from an earlier saved version.</Text>
              )}
            </Cluster>
            <Text>{suggestionText(suggestion.type, suggestion.names)}</Text>
            {suggestion.decidable ? (
              <SuggestionDecisionForms
                intakeId={intakeId}
                suggestionId={suggestion.id}
              />
            ) : null}
          </Stack>
        );
      })}
    </Stack>
  );
}

// DEV-001 (journey fixes, L9): the public directory filtered for this matter:
// its one stated (or suggested) jurisdiction and its saved category, matched
// by name against the directory's own listed choices (public reads only);
// without a single match the unfiltered directory.
async function directoryHrefFor(view: {
  readonly jurisdiction: JurisdictionStatement;
  readonly suggestedJurisdictions: readonly string[];
  readonly routing: RoutingCategory;
}): Promise<string> {
  const directory = await resolveDirectory(
    DISCOVERY_SOURCES,
    discoveryQueryOf({}),
  );
  if (directory.status !== "ready") {
    return "/find-an-attorney";
  }
  const stated =
    view.jurisdiction.kind === "stated"
      ? view.jurisdiction.names
      : view.suggestedJurisdictions;
  const jurisdiction =
    stated.length === 1
      ? directory.jurisdictions.find((option) => option.name === stated[0])
      : directory.jurisdictions.length === 1
        ? directory.jurisdictions[0]
        : undefined;
  if (jurisdiction === undefined) {
    return "/find-an-attorney";
  }
  const routing = view.routing;
  const area =
    routing.kind === "category"
      ? directory.practiceAreas.find((option) => option.name === routing.name)
      : undefined;
  return area === undefined
    ? `/find-an-attorney?jurisdiction=${jurisdiction.id}&availability=any`
    : `/find-an-attorney?jurisdiction=${jurisdiction.id}&practice_area=${area.id}&availability=any`;
}

export default async function ClientIntakePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly intake: string }>;
  readonly searchParams: Promise<
    { readonly questions?: string | string[] } & IntakeContinuationValues
  >;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const { intake } = await params;
  const { questions } = await searchParams;
  // DEV-001 (journey fixes): the attorney selection this matter was started
  // for (checked and rebuilt; anything else is none).
  const continuation = intakeContinuationOf(await searchParams);
  // DEV-001 release 6 (pass 17b2): and the booking panel's exact choice,
  // carried back to the Review with the selection.
  const choice = intakeChoiceOf(await searchParams) ?? NO_BOOKING_CHOICE;
  const view = await resolveIntake(
    CLIENT_INTAKE_SOURCES,
    intake,
    questions === "current",
  );
  // DEV-001 hosted E2E r116 R11: an Intake that is not the caller's (or a
  // malformed id) is a real 404, as on the other record pages.
  if (view.status === "not-found") {
    notFound();
  }
  if (view.status === "ready") {
    const state = INTAKE_STATE_LABELS[view.state];
    const memo = await resolveVoiceMemo(VOICE_MEMO_SOURCES, intake);
    if (memo.status === "unavailable") {
      await logRequestEvent("warn", "client_intake.view_unavailable", {
        route: "/client/intakes/[intake]",
        operation: "resolveVoiceMemo",
        outcome: memo.status,
      });
    }
    const referrals = await resolveIntakeReferrals(DISCOVERY_SOURCES, intake);
    if (referrals.status === "unavailable") {
      await logRequestEvent("warn", "client_intake.view_unavailable", {
        route: "/client/intakes/[intake]",
        operation: "resolveIntakeReferrals",
        outcome: referrals.status,
      });
    }
    const requests = await resolveIntakeRequests(REQUEST_SOURCES, intake);
    if (requests.status === "unavailable") {
      await logRequestEvent("warn", "client_intake.view_unavailable", {
        route: "/client/intakes/[intake]",
        operation: "resolveIntakeRequests",
        outcome: requests.status,
      });
    }
    return (
      <IntakeFrame session={shell.session} title="Your legal matter">
        <Cluster>
          <ClientPill tone={state.tone}>{state.label}</ClientPill>
          <Text tone="muted">
            {view.lastSavedAt === null ? (
              "Nothing saved yet."
            ) : (
              <>
                {`Version ${view.latestRevision} saved `}
                <LocalTime at={view.lastSavedAt} style="day-time" />.
              </>
            )}
          </Text>
        </Cluster>
        {view.editable ? (
          <>
            {view.updateAvailable && view.version === "governing" ? (
              <Alert tone="information" title="Updated questions are available">
                Your draft uses an earlier version of the questions, and you can
                keep using it. To answer the updated questions instead, open
                them, review your answers, and save.
                <Cluster>
                  <ButtonLink
                    variant="secondary"
                    href={`/client/intakes/${view.intakeId}?questions=current`}
                  >
                    Use the updated questions
                  </ButtonLink>
                </Cluster>
              </Alert>
            ) : null}
            {view.version === "current" ? (
              <Alert
                tone="information"
                title="You are answering the updated questions"
              >
                Answers that still apply are filled in for you. Nothing changes
                until you save, and your earlier versions are kept.
              </Alert>
            ) : null}
            {view.prefilled.length > 0 ? (
              <Alert tone="information" title="Filled in from a suggestion">
                {PREFILL_NOTE}
              </Alert>
            ) : null}
            <IntakeForm
              intakeId={view.intakeId}
              latestRevision={view.latestRevision}
              version={view.version}
              questions={view.questions}
              description={view.description}
            />
            {view.version === "governing" ? (
              <SubmitIntakeForm
                intakeId={view.intakeId}
                latestRevision={view.latestRevision}
              />
            ) : null}
            <Heading as="h2" size="md">
              Category
            </Heading>
            <Text>{routingText(view.routing)}</Text>
            <Heading as="h2" size="md">
              Suggestions (optional)
            </Heading>
            <Text tone="muted">{AI_SUGGESTION_NOTE}</Text>
            <SuggestionList
              intakeId={view.intakeId}
              suggestions={view.suggestions}
            />
            {view.canRequestSuggestions && view.latestRevision !== null ? (
              <SuggestionRequestForm
                intakeId={view.intakeId}
                latestRevision={view.latestRevision}
              />
            ) : (
              <Text tone="muted">
                Save your answers first; suggestions are made from your saved
                answers.
              </Text>
            )}
          </>
        ) : (
          <>
            <Table id="client-intake-answers" caption="Your saved answers">
              <thead>
                <tr>
                  <th scope="col">Question</th>
                  <th scope="col">Your answer</th>
                </tr>
              </thead>
              <tbody>
                {view.questions.map((question) => (
                  <tr key={question.id}>
                    <th scope="row">{question.prompt}</th>
                    <td>{answerText(question)}</td>
                  </tr>
                ))}
                <tr>
                  <th scope="row">{view.description.prompt}</th>
                  <td>
                    {view.description.value === ""
                      ? "Not answered"
                      : view.description.value}
                  </td>
                </tr>
              </tbody>
            </Table>
            <Alert tone="information" title="Where attorneys may be relevant">
              {view.suggestedJurisdictions.length > 0
                ? jurisdictionSuggestion({
                    kind: "stated",
                    names: view.suggestedJurisdictions,
                  })
                : jurisdictionSuggestion(view.jurisdiction)}{" "}
              {SUGGESTION_NOTE}
            </Alert>
            <Heading as="h2" size="md">
              Category
            </Heading>
            <Text>{routingText(view.routing)}</Text>
            {view.suggestions.length === 0 ? null : (
              <>
                <Heading as="h2" size="md">
                  Suggestions
                </Heading>
                <SuggestionList
                  intakeId={view.intakeId}
                  suggestions={view.suggestions}
                />
              </>
            )}
            {view.changes.length === 0 ? null : (
              <>
                <Heading as="h2" size="md">
                  Changes after submission
                </Heading>
                <Text tone="muted">{CHANGE_NOTE}</Text>
                {view.changes.map((change) => (
                  <IntakeChangeForm
                    key={change}
                    intakeId={view.intakeId}
                    change={change}
                  />
                ))}
              </>
            )}
          </>
        )}
        {continuation === null ? null : referrals.status === "ready" &&
          referrals.canSelect ? (
          <Alert tone="success" title="Your legal matter is ready">
            Continue with the attorney you chose; your request is reviewed next.{" "}
            <AppLink
              className="cx-link"
              href={selectionPathWith(continuation, choice)}
            >
              Continue with your selected attorney
            </AppLink>
          </Alert>
        ) : (
          <Alert tone="information" title="Then continue with your attorney">
            Answer the questions and submit this legal matter; you can then
            continue with the attorney you chose.
          </Alert>
        )}
        <ReferralSection
          view={referrals}
          requests={requests}
          directoryHref={await directoryHrefFor(view)}
        />
        <VoiceMemoSection view={memo} />
        {view.closable ? <CloseIntakeForm intakeId={view.intakeId} /> : null}
      </IntakeFrame>
    );
  }
  if (view.status === "sign-in-required") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Sign in to continue">
          <p className="sm muted">Sign in to see your legal matter.</p>
          <AppLink
            className="btn btn-ink"
            href={`/sign-in?continuation=%2Fclient%2Fintakes%2F${encodeURIComponent(intake)}`}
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
        </ClientGate>
      </SitePage>
    );
  }
  await logRequestEvent("warn", "client_intake.view_unavailable", {
    route: "/client/intakes/[intake]",
    outcome: view.status,
  });
  return (
    <SitePage session={shell.session} signOut={signOut}>
      <ClientGate heading="Legal matter unavailable">
        <Alert tone="error" title="Something went wrong" role="alert">
          Your Intake could not be shown. Please try again later.
        </Alert>
        {ALL_MATTERS}
      </ClientGate>
    </SitePage>
  );
}
