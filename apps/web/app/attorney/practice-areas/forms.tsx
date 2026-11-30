"use client";

// Attorney practice-area forms (DEV-001 pass 5).
//
// Each form posts to its server action and shows only the fixed message for
// the state that action returns. Values shown come from the server-rendered
// page; the server decides afresh on every submission. A hidden request or
// membership field only names which of the attorney's own records a form
// concerns; the server checks that ownership itself.
//
// DEV-001 release 4 (UX plan WP2; Apply.dc.html "Practice areas" and its
// focus-area picker): the catalog picker: one tab per licensed jurisdiction,
// a searchable checkbox list of the configured practice areas offering only
// those the database would accept (never one approved, suspended or already
// requested there), each chosen area opening its specializations (those that
// need review marked) and an optional statement; it posts every chosen area
// at once and shows each one's own result. Each area remains its own request
// and the server decides each one.

import { useActionState, useEffect, useState } from "react";

import {
  INITIAL_PRACTICE_AREA_STATE,
  MAX_BATCH_AREAS,
  type Option,
  type PracticeAreaActionState,
  type RequirementQuestion,
  startableAreas,
  type StartBlockedPair,
  type Subcategory,
} from "../../../src/application/practice-areas.ts";
import {
  Alert,
  Button,
  Choice,
  Cluster,
  FieldGroup,
  SelectField,
  Stack,
  TextAreaField,
  TextField,
} from "../../../src/presentation/design-system.tsx";
import {
  batchResultText,
  OUTCOME_MESSAGES,
} from "../../../src/presentation/practice-area-labels.ts";
import {
  announcingSubmission,
  SubmittedNotice,
} from "../../../src/presentation/submitted-notice.tsx";
import {
  detachDocument,
  openDocument,
  saveRequest,
  setSubcategory,
  startRequest,
  startRequests,
  submitRequest,
  uploadDocument,
  withdrawRequest,
} from "./actions.ts";

type Action = (
  previous: PracticeAreaActionState,
  formData: FormData,
) => Promise<PracticeAreaActionState>;

function useForm(action: Action) {
  return useActionState(action, INITIAL_PRACTICE_AREA_STATE);
}

// Hosted E2E r116 R10: a submitted or resubmitted request leaves the
// refreshed page without its form, so an applied submission is announced to
// the page's notice (SubmittedNotice, at the top of the request page).
const applied = (state: PracticeAreaActionState) =>
  state.status === "outcome" && state.outcome === "applied";
const announcedSubmit = announcingSubmission(
  submitRequest,
  applied,
  "submitted",
);
const announcedResubmit = announcingSubmission(
  submitRequest,
  applied,
  "resubmitted",
);

export { SubmittedNotice };

function errorsOf(state: PracticeAreaActionState, field: string) {
  return state.status === "invalid" ? state.errors[field] : undefined;
}

export function Outcome({
  state,
}: {
  readonly state: PracticeAreaActionState;
}) {
  switch (state.status) {
    case "outcome": {
      const message = OUTCOME_MESSAGES[state.outcome];
      return (
        <Alert
          tone={message.tone}
          title={message.title}
          role={message.tone === "success" ? "status" : "alert"}
        >
          {message.body}
        </Alert>
      );
    }
    case "invalid":
      return (
        <Alert tone="error" title="Check the form" role="alert">
          Some details need attention before this can be sent.
        </Alert>
      );
    case "sign-in-required":
      return (
        <Alert tone="warning" title="Sign in again" role="alert">
          Your session has ended. Sign in again to continue.
        </Alert>
      );
    case "denied":
      return (
        <Alert tone="warning" title="Not available" role="alert">
          This change is not available for this account.
        </Alert>
      );
    case "unavailable":
      return (
        <Alert tone="error" title="Unavailable" role="alert">
          This could not be completed right now. Please try again later.
        </Alert>
      );
    case "step-up-required":
      return (
        <Alert tone="warning" title="Confirm your sign-in" role="alert">
          Nothing was sent. This change needs a sign-in confirmed with a code
          from your authenticator app. Reload this page to confirm it, then try
          again.
        </Alert>
      );
    // DEV-001 pass 6: supporting documents.
    case "document":
      return state.result === "uploaded" ? (
        <Alert tone="success" title="Document added" role="status">
          The document is stored with this request.
        </Alert>
      ) : state.result === "upload_failed" ? (
        <Alert tone="error" title="Upload not completed" role="alert">
          The document could not be stored, so it was not added. Please try
          again.
        </Alert>
      ) : (
        <Alert tone="warning" title="Not available" role="alert">
          This document cannot be opened right now.
        </Alert>
      );
    default:
      return null;
  }
}

function SearchIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7"></circle>
      <path d="m20 20-3.5-3.5"></path>
    </svg>
  );
}

function RemoveIcon() {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6 6l12 12M18 6 6 18"></path>
    </svg>
  );
}

const matching = (label: string, query: string) =>
  label.toLowerCase().includes(query.trim().toLowerCase());

// One chosen practice area: its specializations (searchable, those that need
// review marked) and an optional statement, posted with the pair.
function ChosenArea({
  pair,
  area,
  jurisdiction,
  subcategories,
  selected,
  onToggle,
  onRemove,
  state,
  applicant,
}: {
  readonly pair: string;
  readonly area: string;
  readonly jurisdiction: string;
  readonly subcategories: readonly Subcategory[];
  readonly selected: readonly string[];
  readonly onToggle: (id: string) => void;
  readonly onRemove: () => void;
  readonly state: PracticeAreaActionState;
  // DEV-001 pass 15c: before approval every choice is reviewed with the
  // application, so no specialization is marked as needing its own review.
  readonly applicant: boolean;
}) {
  const [query, setQuery] = useState("");
  const shown = subcategories.filter((sub) => matching(sub.name, query));
  const id = `pa-${pair.replace(":", "-")}`;
  return (
    <section className="rz-pa-area" aria-labelledby={`${id}-title`}>
      <input type="hidden" name="area" value={pair} />
      <div className="row between rz-pa-areah">
        <span className="col">
          <b className="sm" id={`${id}-title`}>
            {area}
          </b>
          <span className="xs muted">{jurisdiction}</span>
        </span>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          onClick={onRemove}
        >
          Remove
        </button>
      </div>
      {subcategories.length === 0 ? (
        <p className="xs subtle">
          No specializations are listed for this area.
        </p>
      ) : (
        <div className="fld">
          <span className="fl">
            Specializations{" "}
            <span className="opt-t">Optional · choose any that apply</span>
          </span>
          <div className="msel">
            <div className="rz-pa-toks">
              {selected.length === 0 ? (
                <span className="xs subtle">None selected yet</span>
              ) : (
                subcategories
                  .filter((sub) => selected.includes(sub.id))
                  .map((sub) => (
                    <span className="tok" key={sub.id}>
                      <span>{sub.name}</span>
                      <button
                        type="button"
                        className="x"
                        onClick={() => onToggle(sub.id)}
                        aria-label={`Remove ${sub.name}`}
                      >
                        <RemoveIcon />
                      </button>
                    </span>
                  ))
              )}
            </div>
            {subcategories.length > 6 ? (
              <label className="field rz-pa-find">
                <SearchIcon />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                  placeholder={`Search ${area} specializations`}
                  aria-label={`Search ${area} specializations`}
                />
              </label>
            ) : null}
            <div className="msel-list rz-pa-list">
              {shown.map((sub) => (
                <label className="check" key={sub.id}>
                  <input
                    type="checkbox"
                    name={`subcategory.${pair}`}
                    value={sub.id}
                    checked={selected.includes(sub.id)}
                    onChange={() => onToggle(sub.id)}
                  />
                  <span className="sm">
                    {sub.name}
                    {sub.approvalRequired && !applicant ? (
                      <span className="tag rz-pa-review">Needs review</span>
                    ) : null}
                  </span>
                </label>
              ))}
              {shown.length === 0 ? (
                <p className="xs subtle">No matches.</p>
              ) : null}
            </div>
          </div>
          {errorsOf(state, `subcategory.${pair}`) === undefined ? null : (
            <span className="err">
              {errorsOf(state, `subcategory.${pair}`)?.[0]}
            </span>
          )}
        </div>
      )}
      <TextAreaField
        id={`${id}-statement`}
        name={`statement.${pair}`}
        label="About your practice in this area (optional)"
        hint="Rosuno’s review team reads this with your request. You can add more details after it’s saved."
        rows={3}
        maxLength={8000}
        errors={errorsOf(state, `statement.${pair}`)}
      />
    </section>
  );
}

// The catalog picker (DEV-001 release 4).
export function CatalogPicker({
  jurisdictions,
  practiceAreas,
  subcategories,
  blocked,
  applicant,
  waitlisted = [],
}: {
  readonly jurisdictions: readonly Option[];
  readonly practiceAreas: readonly Option[];
  readonly subcategories: readonly Subcategory[];
  readonly blocked: readonly StartBlockedPair[];
  // Before approval the areas are sent with the application.
  readonly applicant: boolean;
  // DEV-001 pass 15c: the jurisdictions Rosuno has not opened yet (their
  // requests can't be sent until it does), said before anything is added.
  readonly waitlisted?: readonly string[];
}) {
  const [state, formAction, pending] = useForm(startRequests);
  const [jurisdiction, setJurisdiction] = useState(
    jurisdictions[0]?.value ?? "",
  );
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [specializations, setSpecializations] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  // A batch the server answered leaves the picker empty again.
  useEffect(() => {
    if (state.status === "batch") {
      setChosen([]);
      setSpecializations({});
    }
  }, [state]);
  const offered = startableAreas(
    practiceAreas,
    jurisdictions,
    blocked,
    jurisdiction,
  );
  const shown = offered.filter((a) => matching(a.label, query));
  const pairOf = (area: string) => `${jurisdiction}:${area}`;
  const toggle = (pair: string) =>
    setChosen((list) =>
      list.includes(pair)
        ? list.filter((entry) => entry !== pair)
        : list.length >= MAX_BATCH_AREAS
          ? list
          : [...list, pair],
    );
  const label = (list: readonly Option[], value: string) =>
    list.find((entry) => entry.value === value)?.label ?? "";
  const here = chosen.filter((pair) => pair.startsWith(`${jurisdiction}:`));
  return (
    <form
      action={formAction}
      className="rz rz-pa"
      data-unsaved={chosen.length > 0 ? "true" : undefined}
    >
      <Outcome state={state} />
      {state.status === "batch" ? (
        <ul
          className="rz-pa-results"
          aria-label="What happened to each practice area"
          role="status"
        >
          {state.results.map((result) => {
            const text = batchResultText(result);
            return (
              <li
                key={`${result.jurisdictionId}:${result.practiceAreaId}`}
                data-tone={text.tone}
              >
                <b className="sm">
                  {`${label(practiceAreas, result.practiceAreaId)} · ${label(jurisdictions, result.jurisdictionId)}`}
                </b>
                <span className="xs">{text.text}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {jurisdictions.length > 1 ? (
        <div className="seg rz-pa-tabs" role="group" aria-label="Jurisdiction">
          {jurisdictions.map((j) => (
            <button
              type="button"
              key={j.value}
              className={j.value === jurisdiction ? "on" : undefined}
              aria-pressed={j.value === jurisdiction}
              onClick={() => {
                setJurisdiction(j.value);
                setQuery("");
              }}
            >
              {j.label}
              {chosen.some((pair) => pair.startsWith(`${j.value}:`)) ? (
                <span className="rz-pa-count">
                  {
                    chosen.filter((pair) => pair.startsWith(`${j.value}:`))
                      .length
                  }
                </span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
      {waitlisted.includes(jurisdiction) ? (
        <p className="xs rz-pa-wait" role="note">
          {applicant
            ? `Rosuno isn’t open in ${label(jurisdictions, jurisdiction)} yet. Areas added here can’t be sent with your application until it opens.`
            : `Rosuno isn’t open in ${label(jurisdictions, jurisdiction)} yet. Requests here can be sent once it opens.`}
        </p>
      ) : null}
      <div className="fld">
        <span className="fl">
          {`Practice areas in ${label(jurisdictions, jurisdiction)}`}{" "}
          <span className="opt-t">Choose all that apply</span>
        </span>
        <div className="msel">
          <div className="rz-pa-toks">
            {here.length === 0 ? (
              <span className="xs subtle">None selected yet</span>
            ) : (
              here.map((pair) => {
                const name = label(practiceAreas, pair.split(":")[1]);
                return (
                  <span className="tok" key={pair}>
                    <span>{name}</span>
                    <button
                      type="button"
                      className="x"
                      onClick={() => toggle(pair)}
                      aria-label={`Remove ${name}`}
                    >
                      <RemoveIcon />
                    </button>
                  </span>
                );
              })
            )}
          </div>
          <label className="field rz-pa-find">
            <SearchIcon />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder="Search practice areas"
              aria-label="Search practice areas"
            />
          </label>
          <div className="msel-list rz-pa-list">
            {shown.map((a) => (
              <label className="check" key={a.value}>
                <input
                  type="checkbox"
                  checked={chosen.includes(pairOf(a.value))}
                  onChange={() => toggle(pairOf(a.value))}
                />
                <span className="sm">{a.label}</span>
              </label>
            ))}
            {offered.length === 0 ? (
              <p className="xs subtle">
                Every practice area here is already approved or requested.
              </p>
            ) : shown.length === 0 ? (
              <p className="xs subtle">No matches.</p>
            ) : null}
          </div>
        </div>
        {errorsOf(state, "area") === undefined ? null : (
          <span className="err">{errorsOf(state, "area")?.[0]}</span>
        )}
      </div>
      {chosen.map((pair) => {
        const [j, a] = pair.split(":");
        return (
          <ChosenArea
            key={pair}
            pair={pair}
            area={label(practiceAreas, a)}
            jurisdiction={label(jurisdictions, j)}
            subcategories={subcategories.filter(
              (sub) => sub.practiceAreaId === a,
            )}
            selected={specializations[pair] ?? []}
            onToggle={(id) =>
              setSpecializations((all) => {
                const now = all[pair] ?? [];
                return {
                  ...all,
                  [pair]: now.includes(id)
                    ? now.filter((entry) => entry !== id)
                    : [...now, id],
                };
              })
            }
            onRemove={() => toggle(pair)}
            state={state}
            applicant={applicant}
          />
        );
      })}
      <p className="xs subtle">
        {applicant
          ? "The areas you add are sent with your application. Rosuno reviews each one on its own."
          : "Each area is sent to Rosuno’s review on its own: approving one doesn’t approve another."}
      </p>
      <Cluster>
        <Button
          variant="primary"
          type="submit"
          disabled={pending || chosen.length === 0}
        >
          {chosen.length === 0
            ? "Choose practice areas"
            : applicant
              ? `Add ${chosen.length === 1 ? "1 practice area" : `${chosen.length} practice areas`}`
              : `Request ${chosen.length === 1 ? "1 practice area" : `${chosen.length} practice areas`}`}
        </Button>
      </Cluster>
    </form>
  );
}

// Requests review of one specialization that needs approval, on an approved
// membership.
export function RequestSpecializationForm({
  jurisdictionId,
  practiceAreaId,
  subcategory,
}: {
  readonly jurisdictionId: string;
  readonly practiceAreaId: string;
  readonly subcategory: Subcategory;
}) {
  const [state, formAction, pending] = useForm(startRequest);
  return (
    <form action={formAction}>
      <input type="hidden" name="kind" value="subcategories" />
      <input type="hidden" name="jurisdiction" value={jurisdictionId} />
      <input type="hidden" name="practice_area" value={practiceAreaId} />
      <input type="hidden" name="subcategory" value={subcategory.id} />
      <Cluster>
        <Button variant="secondary" type="submit" disabled={pending}>
          Request
        </Button>
      </Cluster>
      <Outcome state={state} />
    </form>
  );
}

export function SpecializationToggle({
  membership,
  subcategory,
  selected,
}: {
  readonly membership: string;
  readonly subcategory: Subcategory;
  readonly selected: boolean;
}) {
  const [state, formAction, pending] = useForm(setSubcategory);
  return (
    <form action={formAction}>
      <input type="hidden" name="membership" value={membership} />
      <input type="hidden" name="subcategory" value={subcategory.id} />
      <input type="hidden" name="selected" value={selected ? "no" : "yes"} />
      <Cluster>
        <span className="sm">{subcategory.name}</span>
        <Button variant="secondary" type="submit" disabled={pending}>
          {selected ? "Remove" : "Add"}
        </Button>
      </Cluster>
      <Outcome state={state} />
    </form>
  );
}

export function RequestDetailsForm({
  request,
  statement,
  answers,
  questions,
  acknowledgments,
  acknowledged,
  subcategories,
  chosen,
  statementRequired,
  idPrefix = "pa",
}: {
  // DEV-001 release 4: several of these forms can share a page (one per
  // practice area), each with its own field ids.
  readonly idPrefix?: string;
  readonly request: string;
  readonly statement: string;
  readonly answers: Readonly<Record<string, string>>;
  readonly questions: readonly RequirementQuestion[];
  readonly acknowledgments: readonly {
    readonly key: string;
    readonly text: string;
  }[];
  readonly acknowledged: readonly string[];
  readonly subcategories: readonly Subcategory[];
  readonly chosen: readonly string[];
  readonly statementRequired: boolean;
}) {
  const [state, formAction, pending] = useForm(saveRequest);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="request" value={request} />
        <TextAreaField
          id={`${idPrefix}-statement`}
          name="statement"
          label={
            statementRequired ? "Your statement" : "Your statement (optional)"
          }
          hint="Describe your practice in this area for Rosuno's review."
          rows={6}
          maxLength={8000}
          defaultValue={statement}
          errors={errorsOf(state, "statement")}
        />
        {questions.map((question) => (
          <TextAreaField
            key={question.key}
            id={`${idPrefix}-answer-${question.key}`}
            name={`answer.${question.key}`}
            label={
              question.required
                ? question.label
                : `${question.label} (optional)`
            }
            hint={question.help ?? undefined}
            rows={3}
            maxLength={question.maxLength}
            defaultValue={answers[question.key] ?? ""}
            errors={errorsOf(state, `answer.${question.key}`)}
          />
        ))}
        {subcategories.length === 0 ? null : (
          <FieldGroup
            id={`${idPrefix}-subcategories`}
            legend="Specializations"
            hint="Those marked “Needs review” are shown only after Rosuno approves them."
          >
            {subcategories.map((sub) => (
              <Choice
                key={sub.id}
                type="checkbox"
                name="subcategory"
                value={sub.id}
                defaultChecked={chosen.includes(sub.id)}
                label={
                  sub.approvalRequired ? `${sub.name} (Needs review)` : sub.name
                }
              />
            ))}
          </FieldGroup>
        )}
        {acknowledgments.length === 0 ? null : (
          <FieldGroup
            id={`${idPrefix}-acknowledgments`}
            legend="Acknowledgments"
          >
            {acknowledgments.map((a) => (
              <Choice
                key={a.key}
                type="checkbox"
                name={`ack.${a.key}`}
                value="yes"
                defaultChecked={acknowledged.includes(a.key)}
                label={a.text}
              />
            ))}
          </FieldGroup>
        )}
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            Save
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function SubmitRequestForm({
  request,
  resubmit,
}: {
  readonly request: string;
  readonly resubmit: boolean;
}) {
  const [state, formAction, pending] = useForm(
    resubmit ? announcedResubmit : announcedSubmit,
  );
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="request" value={request} />
        <Cluster>
          <Button variant="primary" type="submit" disabled={pending}>
            {resubmit ? "Update and resubmit" : "Submit for review"}
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function WithdrawRequestForm({ request }: { readonly request: string }) {
  const [state, formAction, pending] = useForm(withdrawRequest);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="request" value={request} />
        <Cluster>
          <Button variant="tertiary" type="submit" disabled={pending}>
            Withdraw this request
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

// DEV-001 pass 6: one supporting document upload (PDF, PNG or JPEG, at most
// 1 MB; the server checks the file's own bytes and the database checks the
// request and its maximum again).
export function DocumentUploadForm({ request }: { readonly request: string }) {
  const [state, formAction, pending] = useForm(uploadDocument);
  return (
    <form action={formAction}>
      <Stack>
        <Outcome state={state} />
        <input type="hidden" name="request" value={request} />
        <TextField
          id={`practice-area-document-${request}`}
          name="document"
          type="file"
          accept="application/pdf,image/png,image/jpeg"
          label="Supporting document"
          hint="A PDF, PNG or JPEG file of at most 1 MB."
          required
          errors={errorsOf(state, "document")}
        />
        <Cluster>
          <Button variant="secondary" type="submit" disabled={pending}>
            Upload document
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function DocumentDetachForm({
  request,
  resource,
}: {
  readonly request: string;
  readonly resource: string;
}) {
  const [state, formAction, pending] = useForm(detachDocument);
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="request" value={request} />
        <input type="hidden" name="resource" value={resource} />
        <Cluster>
          <Button variant="tertiary" type="submit" disabled={pending}>
            Remove from request
          </Button>
        </Cluster>
      </Stack>
    </form>
  );
}

export function DocumentOpenForm({ resource }: { readonly resource: string }) {
  const [state, formAction, pending] = useForm(openDocument);
  return (
    <form action={formAction}>
      <Stack gap="tight">
        <Outcome state={state} />
        <input type="hidden" name="resource" value={resource} />
        {state.status === "download" ? (
          <Cluster>
            <a
              className="btn btn-quiet"
              data-variant="tertiary"
              href={state.url}
            >
              Download now
            </a>
          </Cluster>
        ) : (
          <Cluster>
            <Button variant="tertiary" type="submit" disabled={pending}>
              Open
            </Button>
          </Cluster>
        )}
      </Stack>
    </form>
  );
}
