// The attorney's practice areas as one card per practice area and
// jurisdiction (DEV-001 release 4, UX plan WP2 2.3 and 2.4).
//
// Presentation of the practice-area overview the page already read (the
// attorney's own memberships and requests): each pair's own state as a pill,
// its specializations, and its next action in plain words: the details a
// draft still needs filled in right there (the existing save and submit
// forms), an information request answered on the request's own page, the
// specializations of an approved area managed in place. Every state shown is
// the database's, every change goes through the existing actions, and each
// area stays its own request: approving one never approves another.
//
// DEV-001 release 5, pass 16b (the five-section application): in the
// application's practice areas section a draft's card holds only its
// specializations and optional note (what configuration requires is filled
// in under Verification & documents, which the card links to), saved when
// the applicant leaves the section.

import type {
  Membership,
  PracticeAreaOverview,
  RequestSummary,
  Subcategory,
} from "../../../src/application/practice-areas.ts";
import { AppLink } from "../../../src/presentation/app-link.tsx";
import { StatusPill } from "../../../src/presentation/applicant-frame.tsx";
import type { Tone } from "../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import { areaShownText } from "../../../src/presentation/practice-area-labels.ts";
import { StickyDisclosure } from "../../../src/presentation/sticky-disclosure.tsx";
import {
  RequestDetailsForm,
  RequestSpecializationForm,
  SpecializationToggle,
  SubmitRequestForm,
} from "./forms.tsx";

type Ready = Extract<PracticeAreaOverview, { readonly status: "ready" }>;

const OPEN = ["draft", "submitted", "under_review", "information_requested"];

type Pair = {
  readonly key: string;
  readonly jurisdiction: string;
  readonly practiceAreaId: string;
  readonly practiceArea: string;
  readonly membership: Membership | null;
  // The pair's open area request, else its latest one.
  readonly request: RequestSummary | null;
  // Open requests for specializations of an approved area.
  readonly specializationRequests: readonly RequestSummary[];
};

// One pair per practice area and jurisdiction, from the memberships and the
// area requests, by jurisdiction and practice area.
export function pairsOf(view: Ready): readonly Pair[] {
  const pairs = new Map<string, Pair>();
  const keyOf = (jurisdictionId: string, practiceAreaId: string) =>
    `${jurisdictionId}:${practiceAreaId}`;
  const areaRequests = (key: string) =>
    view.requests
      .filter(
        (r) =>
          r.kind === "area" &&
          keyOf(r.jurisdictionId, r.practiceAreaId) === key,
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const pick = (list: readonly RequestSummary[]) =>
    list.find((r) => OPEN.includes(r.state)) ?? list[0] ?? null;
  for (const membership of view.memberships) {
    const key = keyOf(membership.jurisdictionId, membership.practiceAreaId);
    const open = areaRequests(key).find((r) => OPEN.includes(r.state)) ?? null;
    pairs.set(key, {
      key,
      jurisdiction: membership.jurisdiction,
      practiceAreaId: membership.practiceAreaId,
      practiceArea: membership.practiceArea,
      membership,
      request: open,
      specializationRequests: view.requests.filter(
        (r) =>
          r.kind === "subcategories" &&
          keyOf(r.jurisdictionId, r.practiceAreaId) === key &&
          OPEN.includes(r.state),
      ),
    });
  }
  for (const request of view.requests) {
    const key = keyOf(request.jurisdictionId, request.practiceAreaId);
    if (request.kind !== "area" || pairs.has(key)) {
      continue;
    }
    pairs.set(key, {
      key,
      jurisdiction: request.jurisdiction,
      practiceAreaId: request.practiceAreaId,
      practiceArea: request.practiceArea,
      membership: null,
      request: pick(areaRequests(key)),
      specializationRequests: [],
    });
  }
  return [...pairs.values()].sort(
    (a, b) =>
      a.jurisdiction.localeCompare(b.jurisdiction) ||
      a.practiceArea.localeCompare(b.practiceArea),
  );
}

type State = {
  readonly tone: Tone;
  readonly pill: string;
  readonly note: string;
};

// A pair's state in plain words: an open request first (what the attorney
// can do), else the membership's own status.
function stateOf(pair: Pair, applicant: boolean): State {
  const request = pair.request;
  // DEV-001 pass 15c: a draft in a jurisdiction that is not open yet can't
  // be sent (the database refuses it), whatever its details.
  if (request !== null && request.state === "draft" && request.waitlist) {
    return {
      tone: "warning",
      pill: "Not open yet",
      note:
        request.origin === "application"
          ? `Rosuno isn’t open in ${pair.jurisdiction} yet, so this can’t be sent with your application. Withdraw it to submit now; you can request it again once Rosuno opens there.`
          : `Rosuno isn’t open in ${pair.jurisdiction} yet. You can send it once Rosuno opens there.`,
    };
  }
  if (request !== null && OPEN.includes(request.state)) {
    switch (request.state) {
      case "draft":
        return request.origin === "application"
          ? request.complete
            ? {
                tone: "neutral",
                pill: "Ready to send",
                note: applicant
                  ? "Sent with your application when you submit it."
                  : "Waiting for your application to be sent.",
              }
            : {
                tone: "warning",
                pill: "To finish",
                note: "Add the details Rosuno asks for, then it goes with your application.",
              }
          : request.complete
            ? {
                tone: "neutral",
                pill: "Draft",
                note: "Ready to send to Rosuno for review.",
              }
            : {
                tone: "warning",
                pill: "To finish",
                note: "Add the details Rosuno asks for, then send it.",
              };
      case "information_requested":
        return {
          tone: "warning",
          pill: "More information needed",
          note: "Rosuno’s review team asked for more. Update the request and send it again.",
        };
      default:
        return {
          tone: "information",
          pill: "Waiting for review",
          note: "Rosuno’s review team is looking at it. Nothing to do unless they ask.",
        };
    }
  }
  const membership = pair.membership;
  if (membership !== null) {
    switch (membership.status) {
      case "authorised":
        return {
          tone: membership.listed ? "success" : "neutral",
          pill: "Approved",
          note: areaShownText(membership),
        };
      case "requested":
        return {
          tone: "information",
          pill: "Waiting for review",
          note: "Rosuno’s review team is looking at it. Nothing to do unless they ask.",
        };
      case "refused":
        return {
          tone: "warning",
          pill: "Not approved",
          note: "You can request it again above.",
        };
      case "withdrawn":
        return {
          tone: "neutral",
          pill: "Withdrawn",
          note: "You can request it again above.",
        };
      case "suspended":
        return {
          tone: "warning",
          pill: "Paused by Rosuno",
          note: "This approval is paused. Contact support to find out more.",
        };
      case "revoked":
        return {
          tone: "error",
          pill: "Approval ended",
          note: "This approval has ended. Contact support to find out more.",
        };
      default:
        return { tone: "neutral", pill: "Recorded", note: "" };
    }
  }
  return request?.state === "denied"
    ? {
        tone: "warning",
        pill: "Not approved",
        note: "You can request it again above.",
      }
    : {
        tone: "neutral",
        pill: "Withdrawn",
        note: "You can request it again above.",
      };
}

function SpecializationManager({
  membership,
  subcategories,
}: {
  readonly membership: Membership;
  readonly subcategories: readonly Subcategory[];
}) {
  return (
    <StickyDisclosure summary="Manage specializations">
      {subcategories.map((sub) =>
        sub.approvalRequired ? (
          <div className="row rz-pa-subrow" key={sub.id}>
            <span className="sm">
              {sub.name}{" "}
              <span className="xs subtle">
                {membership.heldSubcategories.includes(sub.name)
                  ? "Approved"
                  : "Needs review"}
              </span>
            </span>
            {membership.heldSubcategories.includes(sub.name) ? (
              <SpecializationToggle
                membership={membership.id}
                subcategory={sub}
                selected
              />
            ) : (
              <RequestSpecializationForm
                jurisdictionId={membership.jurisdictionId}
                practiceAreaId={membership.practiceAreaId}
                subcategory={sub}
              />
            )}
          </div>
        ) : (
          <SpecializationToggle
            key={sub.id}
            membership={membership.id}
            subcategory={sub}
            selected={membership.heldSubcategories.includes(sub.name)}
          />
        ),
      )}
    </StickyDisclosure>
  );
}

export function PracticeAreaCards({
  view,
  applicant,
  readOnly = false,
  verificationHref = null,
  testEnvironment = false,
}: {
  readonly view: Ready;
  readonly applicant: boolean;
  // While the application is under review nothing can be changed here.
  readonly readOnly?: boolean;
  // DEV-001 pass 16b: the application's Verification & documents section:
  // a draft's card then holds its specializations and note only, and links
  // there for what configuration requires.
  readonly verificationHref?: string | null;
  // DEV-001 release 6 (pass 18e): Staging or development (configuration's
  // asks are marked as test configuration there).
  readonly testEnvironment?: boolean;
}) {
  const pairs = pairsOf(view);
  if (pairs.length === 0) {
    return (
      <p className="sm muted">
        You haven&apos;t chosen any practice areas yet.
      </p>
    );
  }
  return (
    <ul className="rz rz-pa-cards" aria-label="Your practice areas">
      {pairs.map((pair) => {
        const state = stateOf(pair, applicant);
        const own = view.subcategories.filter(
          (sub) => sub.practiceAreaId === pair.practiceAreaId,
        );
        const request = pair.request;
        const editable =
          request !== null &&
          (request.state === "draft" ||
            request.state === "information_requested");
        const named = (ids: readonly string[]) =>
          own.filter((sub) => ids.includes(sub.id)).map((sub) => sub.name);
        const specializations =
          pair.membership?.status === "authorised"
            ? pair.membership.heldSubcategories
            : request === null
              ? []
              : named(request.subcategoryIds);
        return (
          <li className="rz-pa-card" key={pair.key}>
            <div className="rz-pa-cardh">
              <span className="col">
                <b className="sm">{pair.practiceArea}</b>
                <span className="xs muted">{pair.jurisdiction}</span>
              </span>
              <StatusPill tone={state.tone}>{state.pill}</StatusPill>
            </div>
            {state.note === "" ? null : verificationHref !== null &&
              request !== null &&
              request.state === "draft" &&
              !request.complete &&
              !request.waitlist ? (
              <p className="xs muted">
                Rosuno asks for a few details for this area.{" "}
                <AppLink
                  className="link"
                  href={verificationHref}
                  data-section-link=""
                >
                  Add them in Verification &amp; documents
                </AppLink>
              </p>
            ) : (
              <p className="xs muted">{state.note}</p>
            )}
            {specializations.length === 0 ? null : (
              <div className="rz-pa-toks">
                {specializations.map((name) => (
                  <span className="tag" key={name}>
                    {name}
                  </span>
                ))}
              </div>
            )}
            {pair.membership?.status === "authorised" &&
            pair.membership.effectiveFrom !== null ? (
              <p className="xs subtle">
                Approved from{" "}
                <LocalTime at={pair.membership.effectiveFrom} style="date" />
              </p>
            ) : null}
            {pair.specializationRequests.length === 0 ? null : (
              <p className="xs subtle">
                {`Specializations waiting for review: ${pair.specializationRequests
                  .flatMap((r) => named(r.subcategoryIds))
                  .join(", ")}`}
              </p>
            )}
            {!readOnly &&
            request !== null &&
            request.state === "draft" &&
            verificationHref !== null ? (
              own.length === 0 &&
              (request.requirements?.statementRequired ?? false) ? null : (
                <StickyDisclosure
                  summary={
                    own.length === 0
                      ? "Add a note for the review team"
                      : "Specializations and a note for the review team"
                  }
                >
                  <RequestDetailsForm
                    idPrefix={`pa-${request.id}`}
                    request={request.id}
                    statement={request.statement ?? ""}
                    answers={request.answers}
                    questions={request.requirements?.questions ?? []}
                    acknowledgments={
                      request.requirements?.acknowledgments ?? []
                    }
                    acknowledged={request.acknowledgedKeys}
                    subcategories={own}
                    chosen={request.subcategoryIds}
                    statementRequired={
                      request.requirements?.statementRequired ?? false
                    }
                    fields="specializations"
                    autosave
                  />
                </StickyDisclosure>
              )
            ) : !readOnly && request !== null && request.state === "draft" ? (
              <StickyDisclosure
                summary={
                  request.complete
                    ? "Review the details"
                    : "Add the details Rosuno asks for"
                }
                open={!request.complete}
              >
                <RequestDetailsForm
                  idPrefix={`pa-${request.id}`}
                  request={request.id}
                  statement={request.statement ?? ""}
                  answers={request.answers}
                  questions={request.requirements?.questions ?? []}
                  acknowledgments={request.requirements?.acknowledgments ?? []}
                  acknowledged={request.acknowledgedKeys}
                  subcategories={own}
                  chosen={request.subcategoryIds}
                  statementRequired={
                    request.requirements?.statementRequired ?? false
                  }
                  testEnvironment={testEnvironment}
                />
                {request.origin === "supplemental" ? (
                  <SubmitRequestForm request={request.id} resubmit={false} />
                ) : null}
              </StickyDisclosure>
            ) : null}
            <div className="row rz-pa-acts">
              {editable ? (
                <AppLink
                  className="link xs"
                  href={`/attorney/practice-areas/requests/${request.id}`}
                >
                  {request.state === "information_requested"
                    ? "Update and resubmit"
                    : "Documents and history"}
                </AppLink>
              ) : request !== null ? (
                <AppLink
                  className="link xs"
                  href={`/attorney/practice-areas/requests/${request.id}`}
                >
                  Open the request
                </AppLink>
              ) : null}
            </div>
            {!readOnly &&
            pair.membership?.status === "authorised" &&
            own.length > 0 ? (
              <SpecializationManager
                membership={pair.membership}
                subcategories={own}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
