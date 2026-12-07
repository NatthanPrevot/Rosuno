// The legal matter inside the booking Review (DEV-001 release 6, pass 18b;
// the owner's directive: "Do not send clients into a separate legal-matter
// dashboard merely because a consultation requires intake information"; the
// booking is one cohesive flow: attorney, Talk Now or Schedule, options,
// sign-in, Review, the minimum intake questions inline, payment, submit).
//
// A signed-in client reviewing a booking choice with no open legal matter
// (or choosing to start a new one) answers the current published question
// set in the Review itself. One server action posts the answers with the
// booking's checked selection and choice, and this use case runs the
// existing steps in order, each through its own existing use case and so
// through the database's own client functions:
//   1. the answers are checked against the current question set, as the
//      submission will check them (nothing is written while one is missing);
//   2. the client's newest draft named by the form is resumed (its own,
//      still a draft: saveIntakeRevision checks both), or a new legal matter
//      is started (startIntake), so a retry never starts a second one;
//   3. the answers are saved as one revision under the current version
//      (saveIntakeRevision; an unchanged draft keeps its revision);
//   4. the legal matter is submitted (submitIntake);
//   5. the booking's selection is recorded for it (createReferral, the
//      filtered write the Review's matter choice already uses).
// The client then goes on to the Review of exactly that Referral with the
// same choice (option, start and the price shown), where the database's
// quote, the optional message and Send are. Every outcome is the database's
// own; after a legal matter exists the state names it (and its revision), so
// the form resumes it. Nothing the browser sends chooses an identity, a
// state, a price or a destination: the destination is rebuilt from the
// database's referral id and the checked choice. It never throws.

import {
  checkBookingMatterAnswers,
  saveIntakeRevision,
  startIntake,
  submitIntake,
  type FieldErrors,
} from "./client-intake.ts";
import { requestReviewPathFor } from "./consultation-request.ts";
import { createReferral, type DiscoverySources } from "./discovery.ts";
import { isUuid } from "./professional-records.ts";
import {
  bookingChoiceFrom,
  bookingChoiceQuery,
  selectionFields,
  selectionFrom,
  type BookingChoice,
  type Selection,
} from "./sign-in-continuation.ts";

export type BookingMatterDraftState = {
  readonly intakeId: string;
  readonly revision: number | null;
};

export type BookingMatterState =
  | { readonly status: "idle" }
  | {
      readonly status: "created";
      readonly referralId: string;
      readonly destination: string;
    }
  | {
      readonly status: "invalid";
      readonly fieldErrors: FieldErrors;
      readonly draft: BookingMatterDraftState | null;
    }
  | {
      readonly status:
        | "malformed"
        | "rate-limited"
        | "conflict"
        | "not-available"
        | "attorney-not-available"
        | "incomplete"
        | "sign-in-required"
        | "denied"
        | "unavailable"
        | "outcome-unknown";
      readonly draft: BookingMatterDraftState | null;
    };

export const INITIAL_BOOKING_MATTER_STATE: BookingMatterState = Object.freeze({
  status: "idle",
});

type FailureStatus = Extract<
  BookingMatterState,
  { readonly draft: BookingMatterDraftState | null }
>["status"];

function failed(
  status: Exclude<FailureStatus, "invalid">,
  draft: BookingMatterDraftState | null,
): BookingMatterState {
  return Object.freeze({ status, draft }) as BookingMatterState;
}

const SELECTION_NAMES = Object.freeze([
  "attorney",
  "jurisdiction",
  "practice_area",
  "availability",
  "page",
  "path",
  "modality",
  "duration",
  "max_price",
]);
const CHOICE_NAMES = Object.freeze(["option", "day", "slot", "price"]);

// One text field at most once (absent is undefined); a repeated or non-text
// field is null.
function single(formData: FormData, name: string): string | null | undefined {
  const values = formData.getAll(name);
  if (values.length === 0) {
    return undefined;
  }
  return values.length === 1 && typeof values[0] === "string"
    ? values[0]
    : null;
}

// The booking's selection, choice and resumable legal matter from the form,
// each checked as the continuation checks it; null when anything is
// malformed (never broadened).
export function bookingMatterFormOf(formData: FormData): {
  readonly selection: Selection;
  readonly choice: BookingChoice;
  readonly draft: BookingMatterDraftState | null;
} | null {
  const values: Record<string, string | undefined> = {};
  for (const name of [...SELECTION_NAMES, ...CHOICE_NAMES]) {
    const value = single(formData, name);
    if (value === null) {
      return null;
    }
    values[name] = value;
  }
  const selection = selectionFrom(values);
  const choice = bookingChoiceFrom(values);
  const intake = single(formData, "intake");
  const expected = single(formData, "expected_revision");
  if (
    selection === null ||
    selection.requestPath === null ||
    choice === null ||
    intake === null ||
    expected === null ||
    (intake !== undefined && intake !== "" && !isUuid(intake)) ||
    (expected !== undefined &&
      expected !== "" &&
      !/^[1-9][0-9]{0,8}$/.test(expected))
  ) {
    return null;
  }
  const draft =
    intake === undefined || intake === ""
      ? null
      : Object.freeze({
          intakeId: intake,
          revision:
            expected === undefined || expected === "" ? null : Number(expected),
        });
  return Object.freeze({ selection, choice, draft });
}

// The answer fields of the form (q:<question id> and description), copied
// as they were posted; the use cases read and check them.
function answerEntries(
  formData: FormData,
): readonly [string, FormDataEntryValue][] {
  return [...formData.entries()].filter(
    ([name]) => name.startsWith("q:") || name === "description",
  );
}

export function bookingReviewDestinationOf(
  referralId: string,
  choice: BookingChoice,
): string {
  return [requestReviewPathFor(referralId), ...bookingChoiceQuery(choice)].join(
    "&",
  );
}

export async function submitBookingMatter(
  sources: DiscoverySources,
  formData: unknown,
): Promise<BookingMatterState> {
  let draft: BookingMatterDraftState | null = null;
  try {
    if (!(formData instanceof FormData)) {
      return failed("unavailable", null);
    }
    const form = bookingMatterFormOf(formData);
    if (form === null) {
      return failed("malformed", null);
    }
    draft = form.draft;
    // 1. Every answer the submission needs, before anything is written.
    const checked = await checkBookingMatterAnswers(
      sources.clientIntake,
      formData,
    );
    if (checked.status === "invalid") {
      return Object.freeze({
        status: "invalid",
        fieldErrors: checked.fieldErrors,
        draft,
      });
    }
    if (checked.status !== "ok") {
      return failed(checked.status, draft);
    }
    // 2. The draft named (the server checks it is the client's own draft),
    // or a new legal matter.
    if (draft === null) {
      const started = await startIntake(sources.clientIntake);
      if (started.status !== "created") {
        return failed(
          started.status === "rate-limited" ||
            started.status === "sign-in-required" ||
            started.status === "denied" ||
            started.status === "outcome-unknown"
            ? started.status
            : "unavailable",
          null,
        );
      }
      draft = Object.freeze({ intakeId: started.intakeId, revision: null });
    }
    // 3. One revision under the current version.
    const save = new FormData();
    save.set("intake", draft.intakeId);
    save.set(
      "expected_revision",
      draft.revision === null ? "" : String(draft.revision),
    );
    save.set("version", "current");
    for (const [name, value] of answerEntries(formData)) {
      save.append(name, value);
    }
    const saved = await saveIntakeRevision(sources.clientIntake, save);
    let revision: number | null;
    if (saved.status === "saved") {
      revision = saved.revision;
    } else if (saved.status === "unchanged" && draft.revision !== null) {
      revision = draft.revision;
    } else if (saved.status === "invalid") {
      return Object.freeze({
        status: "invalid",
        fieldErrors: saved.fieldErrors,
        draft,
      });
    } else {
      return failed(
        saved.status === "rate-limited" ||
          saved.status === "conflict" ||
          saved.status === "sign-in-required" ||
          saved.status === "denied" ||
          saved.status === "outcome-unknown"
          ? saved.status
          : saved.status === "not-editable" ||
              saved.status === "not-found" ||
              saved.status === "version-not-allowed"
            ? "conflict"
            : "unavailable",
        draft,
      );
    }
    draft = Object.freeze({ intakeId: draft.intakeId, revision });
    // 4. The submission.
    const submit = new FormData();
    submit.set("intake", draft.intakeId);
    submit.set("expected_revision", String(revision));
    const submitted = await submitIntake(sources.clientIntake, submit);
    if (
      submitted.status !== "submitted" &&
      submitted.status !== "already-submitted"
    ) {
      return failed(
        submitted.status === "incomplete"
          ? "incomplete"
          : submitted.status === "conflict" ||
              submitted.status === "needs-update" ||
              submitted.status === "not-editable" ||
              submitted.status === "not-found"
            ? "conflict"
            : submitted.status === "sign-in-required" ||
                submitted.status === "denied" ||
                submitted.status === "outcome-unknown"
              ? submitted.status
              : "unavailable",
        draft,
      );
    }
    // A submitted legal matter is no longer a draft to resume; it is open
    // and is chosen by its id from here on.
    const intakeId = draft.intakeId;
    draft = null;
    // 5. The selection, recorded for it through the filtered write.
    const select = new FormData();
    select.set("intake", intakeId);
    for (const [name, value] of selectionFields(form.selection)) {
      select.set(name, value);
    }
    const recorded = await createReferral(sources, select);
    if (recorded.status === "created") {
      return Object.freeze({
        status: "created",
        referralId: recorded.referralId,
        destination: bookingReviewDestinationOf(
          recorded.referralId,
          form.choice,
        ),
      });
    }
    return failed(
      recorded.status === "not-available"
        ? "attorney-not-available"
        : recorded.status === "rate-limited" ||
            recorded.status === "sign-in-required" ||
            recorded.status === "denied" ||
            recorded.status === "outcome-unknown"
          ? recorded.status
          : "unavailable",
      null,
    );
  } catch {
    return failed("unavailable", draft);
  }
}
