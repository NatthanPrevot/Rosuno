"use client";

// The request confirmation form (MVP-001 S6). It posts exactly the Referral,
// the path, the chosen option and, for a scheduled Request, the chosen start
// time, to the request action, and shows only the fixed message for the
// state that action returns. The server decides everything again, the price
// included; a created Request opens its own page (DEV-001 release 6, pass
// 17a: the page the action answered with, through the App Router). DEV-001
// pass 3 (N-C1): or, when its payment step starts, the payment provider's
// hosted page (a full navigation to the provider).
//
// MVP-001 S6 PS-A3: the optional plain-text message, with the maximum the
// server provided and a live character count (Unicode code points, as the
// database counts them). Over the maximum the form says so and cannot be
// sent; the server action and the database check the message again on their
// own. Without a maximum no message field is offered and a fixed sentence
// says so.
//
// DEV-001 release 6 (pass 17b; Request.dc.html 57-92; decision register row
// 39): the message is the reference's "Anything the attorney should know?"
// in the page's left column (the same form's field, by its form attribute,
// sharing the draft with the Send button), and the form also posts the
// listed price and the total the Review shows, which the action compares
// with the database's quote before anything is sent. When the time is no
// longer bookable or the price changed, nothing is sent: the page is drawn
// again with its notice and the client chooses again (never another time or
// price in their place).

import { useRouter } from "next/navigation";
import {
  createContext,
  useActionState,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  INITIAL_BOOKING_MATTER_STATE,
  type BookingMatterState,
} from "../../../../src/application/booking-matter.ts";
import type { QuestionView } from "../../../../src/application/client-intake.ts";
import {
  INITIAL_REQUEST_STATE,
  messageLength,
  type RequestPath,
} from "../../../../src/application/consultation-request.ts";
import {
  ActionDestination,
  Alert,
  AppLink,
  FormSubmit,
  TextAreaField,
} from "../../../../src/presentation/design-system.tsx";
import { keepEntries } from "../../../../src/presentation/form-entries.ts";
import { IntakeQuestionField } from "../../../../src/presentation/intake-question-field.tsx";
import {
  bookingMatterPrefilledText,
  bookingMatterMessage,
  messageOverBy,
  NO_MESSAGE,
  requestMessage,
} from "../../../../src/presentation/request-labels.ts";
import {
  bookingMatterAction,
  createRequestAction,
  type CreateRequestActionState,
} from "../actions.ts";

const FORM_ID = "request-confirm";

const Draft = createContext<{
  readonly draft: string;
  readonly setDraft: (value: string) => void;
} | null>(null);

// The message draft shared by the message field and the Send button.
export function RequestDraft({ children }: { readonly children: ReactNode }) {
  const [draft, setDraft] = useState("");
  return (
    <Draft.Provider value={{ draft, setDraft }}>{children}</Draft.Provider>
  );
}

// The reference's "Anything the attorney should know?" with its count.
export function RequestMessageField({
  messageMaximum,
}: {
  readonly messageMaximum: number | null;
}) {
  const shared = useContext(Draft);
  const draft = shared?.draft ?? "";
  if (messageMaximum === null) {
    return <p className="sm muted">{NO_MESSAGE}</p>;
  }
  const used = messageLength(draft);
  const over = Math.max(0, used - messageMaximum);
  return (
    <div className="fld">
      <label htmlFor="request-message">
        Anything the attorney should know?{" "}
        <span className="opt-t">Optional</span>
      </label>
      <textarea
        id="request-message"
        className="ta"
        name="message"
        form={FORM_ID}
        rows={5}
        placeholder="A sentence or two about what’s going on and what you’d like to ask."
        value={draft}
        aria-describedby="request-message-count"
        aria-invalid={over > 0 ? true : undefined}
        onChange={(event) => shared?.setDraft(event.target.value)}
      />
      <div className="row between">
        <span className="hint">
          {over > 0
            ? messageOverBy(over)
            : "Plain text. It’s kept with your request as you write it."}
        </span>
        <span
          className="hint num"
          id="request-message-count"
          aria-live="polite"
        >
          {`${used} / ${messageMaximum}`}
        </span>
      </div>
    </div>
  );
}

export function ConfirmRequestForm({
  referralId,
  path,
  modality,
  durationMinutes,
  slotStart,
  messageMaximum,
  price,
  total,
}: {
  readonly referralId: string;
  readonly path: RequestPath;
  readonly modality: string;
  readonly durationMinutes: number;
  readonly slotStart: string | null;
  readonly messageMaximum: number | null;
  // DEV-001 release 6 (pass 17b): the listed price and the total shown
  // ("<minor>-<currency>").
  readonly price: string;
  readonly total: string;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState<
    CreateRequestActionState,
    FormData
  >(createRequestAction, INITIAL_REQUEST_STATE);
  const shared = useContext(Draft);
  const used = messageLength(shared?.draft ?? "");
  const over = messageMaximum === null ? 0 : Math.max(0, used - messageMaximum);
  // Final retest M2: after "Payments are temporarily unavailable" the Request
  // was withdrawn, so this selection cannot be sent again (one per referral).
  const withdrawn = state.status === "payments-unavailable";
  const message = requestMessage(state);
  // The answer to Send is brought into view: on a phone or a short window it
  // is drawn below the Send button's fold.
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (message !== null) {
      answer.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [message]);
  // The time or the price changed: the page again, with its notice.
  useEffect(() => {
    if (
      state.status === "slot-unavailable" ||
      state.status === "price-changed"
    ) {
      router.refresh();
    }
  }, [state, router]);
  return (
    <div className="stack l-g10">
      {/* DEV-001 release 6 (pass 17a): the created Request's page, as the
          server answered it. */}
      <ActionDestination to={state.destination ?? null} />
      {message === null ? null : (
        <div ref={answer}>
          <Alert
            tone={message.tone}
            title={message.title}
            role={message.tone === "error" ? "alert" : "status"}
          >
            {message.body}
            {message.link === undefined ? null : (
              <>
                {" "}
                <AppLink href={message.link.href}>{message.link.label}</AppLink>
              </>
            )}
          </Alert>
        </div>
      )}
      <form action={action} id={FORM_ID}>
        <input type="hidden" name="referral" value={referralId} />
        <input type="hidden" name="path" value={path} />
        <input type="hidden" name="modality" value={modality} />
        <input type="hidden" name="duration" value={String(durationMinutes)} />
        {slotStart === null ? null : (
          <input type="hidden" name="slot" value={slotStart} />
        )}
        <input type="hidden" name="price" value={price} />
        <input type="hidden" name="total" value={total} />
        {/* DEV-001 pass 3 (N-C1): one click sends the request and opens the
            payment step. */}
        <FormSubmit
          className="btn btn-ink rz-rq-send"
          disabled={pending || over > 0 || withdrawn}
          pendingLabel={
            <>
              <span className="spin" aria-hidden="true" />
              <span>Checking availability…</span>
            </>
          }
        >
          <span>Send request</span>
        </FormSubmit>
      </form>
    </div>
  );
}

// DEV-001 release 6 (pass 18b; the owner's directive: "Do not send clients
// into a separate legal-matter dashboard merely because a consultation
// requires intake information"): the Review's "Your legal matter" asks the
// current published question set inline (the questions, choices and limits
// come only from the published version the server rendered, drawn by the
// Intake page's own renderer), with the booking's practice area and state
// filled in while unanswered, and posts the answers with the booking's
// checked selection and choice to the booking matter action. The server
// checks the answers, resumes the named draft or starts one, saves,
// submits, records the selection and answers the Review of exactly that
// Referral with the same choice, which opens through the App Router. After a
// legal matter exists, the state names it and its revision, so a retry
// resumes it and never starts a second one. Every answer field keeps what
// the client entered after a refused or failed submission.
export function BookingMatterForm({
  selectionFields,
  choiceFields,
  draft,
  questions,
  description,
  prefilled,
  submitLabel = "Save and continue",
}: {
  // The booking's checked selection and choice, as hidden fields.
  readonly selectionFields: readonly (readonly [string, string])[];
  readonly choiceFields: readonly (readonly [string, string])[];
  readonly draft: {
    readonly intakeId: string;
    readonly latestRevision: number | null;
  } | null;
  readonly questions: readonly QuestionView[];
  readonly description: {
    readonly prompt: string;
    readonly help: string | null;
    readonly required: boolean;
    readonly maxCharacters: number;
    readonly value: string;
  };
  readonly prefilled: readonly string[];
  readonly submitLabel?: string;
}) {
  const router = useRouter();
  const prefilledText = bookingMatterPrefilledText(prefilled);
  const [state, action, pending] = useActionState<BookingMatterState, FormData>(
    bookingMatterAction,
    INITIAL_BOOKING_MATTER_STATE,
  );
  const message = bookingMatterMessage(state);
  // The legal matter to resume: the one the last answer named, else the
  // page's draft.
  const resume =
    "draft" in state
      ? state.draft === null
        ? null
        : { intakeId: state.draft.intakeId, revision: state.draft.revision }
      : draft === null
        ? null
        : { intakeId: draft.intakeId, revision: draft.latestRevision };
  // A legal matter was submitted but the selection was not recorded: the
  // page again, where the open legal matter is offered.
  useEffect(() => {
    if (
      state.status === "attorney-not-available" ||
      state.status === "conflict"
    ) {
      router.refresh();
    }
  }, [state, router]);
  const errorsOf = (field: string) =>
    state.status === "invalid" ? state.fieldErrors[field] : undefined;
  const answerFields = [
    ...questions.map((question) => question.field),
    "description",
  ];
  return (
    <div className="stack l-g12 rz-rq-intake">
      <ActionDestination
        to={state.status === "created" ? state.destination : null}
      />
      {message === null ? null : (
        <Alert
          tone={message.tone}
          title={message.title}
          role={message.tone === "error" ? "alert" : "status"}
        >
          {message.body}
        </Alert>
      )}
      {prefilledText === null ? null : (
        <p className="xs subtle">{prefilledText}</p>
      )}
      <form
        action={action}
        className="stack l-g16"
        onReset={keepEntries(answerFields)}
      >
        {selectionFields.map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        {choiceFields.map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <input type="hidden" name="intake" value={resume?.intakeId ?? ""} />
        <input
          type="hidden"
          name="expected_revision"
          value={
            resume === null || resume.revision === null
              ? ""
              : String(resume.revision)
          }
        />
        {questions.map((question) => (
          <IntakeQuestionField
            key={question.id}
            question={question}
            errors={errorsOf(question.field)}
          />
        ))}
        <TextAreaField
          id="booking-matter-description"
          name="description"
          label={
            description.required
              ? description.prompt
              : `${description.prompt} (optional)`
          }
          hint={description.help ?? undefined}
          errors={errorsOf("description")}
          defaultValue={description.value}
          maxLength={description.maxCharacters}
          rows={4}
        />
        {state.status === "invalid" &&
        state.fieldErrors.submit !== undefined ? (
          <Alert tone="error" role="alert">
            {state.fieldErrors.submit.join(" ")}
          </Alert>
        ) : null}
        <div>
          <FormSubmit
            className="btn btn-ink rz-rq-matter-go"
            disabled={pending || state.status === "created"}
            pendingLabel={
              <>
                <span className="spin" aria-hidden="true" />
                <span>Saving your answers…</span>
              </>
            }
          >
            <span>{submitLabel}</span>
          </FormSubmit>
        </div>
      </form>
    </div>
  );
}
