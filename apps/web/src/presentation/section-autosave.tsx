"use client";

// Autosave for the attorney application's sections (DEV-001 release 5, pass
// 16b; the owner's directive: autosave and resume, and Back or Continue
// never lose edits).
//
// Browser storage is never used (it would keep an applicant's details on a
// shared device), so "autosave" is a save through the existing server
// actions when the applicant leaves a section: Continue, Back, a section on
// the progress rail, a review "Edit" link or the application's own
// navigation (every link marked data-section-link). Before such a link is
// followed:
// - each form that registered here (useSectionSaver) and holds changes is
//   saved through its own server action, if its fields are valid; then the
//   link is followed, so the next page reads the saved record afresh;
// - a form that did not register (one that would create a claim, a
//   practice-area request or a document: a licence or policy still being
//   typed, practice areas chosen but not added, a file not uploaded) is
//   never sent: the visitor stays and is told what isn't added yet, with the
//   way to continue without it;
// - a save that is not confirmed keeps the visitor on the section with
//   "Couldn't save" and a retry.
// Which forms register is the caller's choice per write (see the pass-16b
// report): the profile details and the revision of an existing, unchecked
// claim or practice-area draft, whose writes change one existing record
// and write one audit event per save; none of them is saved on blur, since
// none answers "unchanged" and every save would add an audit event.
//
// Nothing here reads or writes anything but the page's own forms and the
// server actions the caller hands in; nothing is stored. Every save is
// decided again on the server (the step-up gate, the stage, the record).
//
// DEV-001 release 6 (pass 17a): the links are the App Router's (AppLink), so
// the section's own way is taken first: the click is looked at in the
// capture phase, before the link acts, and is held back only when there is
// something to save or to say; the link is then followed with the App
// Router (router.push) instead of a document load.
//
// DEV-001 release 5 (pass 16e; hosted E2E O3): a form may hold a value the
// page filled in for the visitor (the account's own name as the name shown
// to clients, until one is saved). It is saved with the section when the
// visitor leaves it, as any change is, but it is not the visitor's change:
// the indicator says "Unsaved changes" only for what the visitor changed
// (useSectionSaver's changed), so nothing warns on arrival.

import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { AppLink } from "./app-link.tsx";
import { Alert } from "./design-system.tsx";
import { formHasUnsavedChanges } from "./step-continue.tsx";

export type AutosaveStatus = "idle" | "saving" | "saved" | "failed";

type Entry = {
  readonly dirty: boolean;
  // DEV-001 pass 16e: whether the visitor changed what it holds (a prefill
  // alone is dirty, saved on leave, but not changed).
  readonly changed: boolean;
  readonly valid: () => boolean;
  readonly save: () => Promise<boolean>;
};

type Notice =
  | { readonly kind: "pending"; readonly href: string; readonly what: string[] }
  | { readonly kind: "invalid"; readonly href: string }
  | { readonly kind: "failed"; readonly href: string | null };

// One page's registry (a module is loaded once per page view). An entry or
// listener is removed by replacing the collection without it.
let entries = new Map<symbol, Entry>();
let listeners: readonly (() => void)[] = [];
let status: AutosaveStatus = "idle";
let notice: Notice | null = null;
let version = 0;

function emit() {
  version += 1;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  listeners = [...listeners, listener];
  return () => {
    listeners = listeners.filter((entry) => entry !== listener);
  };
}

function useRegistry() {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => 0,
  );
  return {
    status,
    notice,
    // DEV-001 pass 16e: what the visitor changed, for the indicator.
    dirty: [...entries.values()].some((entry) => entry.changed),
  };
}

// A form's own save answered "Saved" (its own button): the indicator says
// so.
export function markSaved() {
  status = "saved";
  notice = null;
  emit();
}

// Registers one form whose changes are saved when the section is left:
// whether it holds changes now, whether its fields are valid, and its save
// (true only for the server's own "saved" answer). DEV-001 pass 16e: and
// whether those changes are the visitor's own (false while the form holds
// only what the page filled in for them; true by default).
export function useSectionSaver({
  dirty,
  changed = true,
  valid,
  save,
}: {
  readonly dirty: boolean;
  readonly changed?: boolean;
  readonly valid: () => boolean;
  readonly save: () => Promise<boolean>;
}) {
  const key = useRef<symbol | null>(null);
  const latest = useRef({ valid, save });
  useEffect(() => {
    latest.current = { valid, save };
  });
  useEffect(() => {
    if (key.current === null) {
      key.current = Symbol("section-form");
    }
    const shown = dirty && changed;
    entries.set(key.current, {
      dirty,
      changed: shown,
      valid: () => latest.current.valid(),
      save: () => latest.current.save(),
    });
    if (shown && status === "saved") {
      status = "idle";
    }
    emit();
  }, [dirty, changed]);
  useEffect(
    () => () => {
      const own = key.current;
      if (own !== null) {
        entries = new Map([...entries].filter(([entry]) => entry !== own));
        emit();
      }
    },
    [],
  );
}

// Saves every registered form that holds changes, one after another.
// "nothing": nothing to save; "invalid": a form's fields are not valid, so
// nothing was sent; "saved"; "failed": a save was not confirmed.
export async function saveSection(): Promise<
  "nothing" | "invalid" | "saved" | "failed"
> {
  const dirty = [...entries.values()].filter((entry) => entry.dirty);
  if (dirty.length === 0) {
    return "nothing";
  }
  if (dirty.some((entry) => !entry.valid())) {
    return "invalid";
  }
  status = "saving";
  notice = null;
  emit();
  let ok = true;
  for (const entry of dirty) {
    try {
      ok = (await entry.save()) && ok;
    } catch {
      ok = false;
    }
  }
  status = ok ? "saved" : "failed";
  emit();
  return ok ? "saved" : "failed";
}

// What leaving the section does first: follow the link at once (nothing
// changed), say that a changed form's fields aren't valid (nothing is
// sent), save the changed forms, or warn about what a form that never
// autosaves still holds (a claim, request or document not added).
export function leaveStepOf(state: {
  readonly dirty: number;
  readonly invalid: number;
  readonly pending: number;
}): "follow" | "invalid" | "save" | "warn" {
  if (state.invalid > 0) {
    return "invalid";
  }
  if (state.dirty > 0) {
    return "save";
  }
  return state.pending > 0 ? "warn" : "follow";
}

// What a form that never autosaves holds, in words (its data-pending
// label), when it holds anything not sent yet.
function pendingIn(scope: ParentNode): string[] {
  return Array.from(scope.querySelectorAll("form"))
    .filter(
      (form) => form.dataset.autosave !== "on" && formHasUnsavedChanges(form),
    )
    .map((form) => form.dataset.pending ?? "a change on this section")
    .filter((what, index, all) => all.indexOf(what) === index);
}

function setNotice(next: Notice | null) {
  notice = next;
  emit();
}

// Follows a link the section's own way: save, then leave.
async function leave(
  href: string,
  scope: ParentNode,
  navigate: (href: string) => void,
) {
  const saved = await saveSection();
  if (saved === "invalid") {
    setNotice({ kind: "invalid", href });
    return;
  }
  if (saved === "failed") {
    setNotice({ kind: "failed", href });
    return;
  }
  const what = pendingIn(scope);
  if (what.length > 0) {
    setNotice({ kind: "pending", href, what });
    return;
  }
  navigate(href);
}

// Mounted once in the section: follows every data-section-link the
// section's way, and shows what happened where the caller puts it.
export function SectionAutosave({ scopeId }: { readonly scopeId: string }) {
  const { notice: shown } = useRegistry();
  const router = useRouter();
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target;
      const link =
        target instanceof Element
          ? target.closest<HTMLAnchorElement>("a[data-section-link]")
          : null;
      const href = link?.getAttribute("href") ?? null;
      if (link === null || href === null || !href.startsWith("/")) {
        return;
      }
      const scope = document.getElementById(scopeId) ?? document;
      const dirty = [...entries.values()].filter((entry) => entry.dirty);
      const step = leaveStepOf({
        dirty: dirty.length,
        invalid: dirty.filter((entry) => !entry.valid()).length,
        pending: pendingIn(scope).length,
      });
      if (step === "follow") {
        return;
      }
      event.preventDefault();
      void leave(href, scope, (next) => router.push(next));
    };
    // Capture: before the link's own click handler navigates.
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [scopeId, router]);
  if (shown === null) {
    return null;
  }
  const title =
    shown.kind === "pending"
      ? "Not added yet"
      : shown.kind === "invalid"
        ? "Some changes can\u2019t be saved yet"
        : "Couldn\u2019t save your changes";
  return (
    <div className="rz-as-notice">
      <Alert tone="warning" title={title} role="alert">
        <p>
          {shown.kind === "pending"
            ? `This section still has ${shown.what.join(", ")}. Add it with its own button, or continue without it.`
            : shown.kind === "invalid"
              ? "Check the fields on this section, then continue, or continue without saving them."
              : "Nothing was lost on this page. Try again, or continue without saving."}
        </p>
        <p className="rz-as-actions">
          {shown.kind === "failed" ? (
            <button
              type="button"
              className="btn btn-line btn-sm"
              onClick={() => {
                const scope = document.getElementById(scopeId) ?? document;
                if (shown.href === null) {
                  setNotice(null);
                  void saveSection().then((result) => {
                    if (result === "failed") {
                      setNotice({ kind: "failed", href: null });
                    }
                  });
                } else {
                  void leave(shown.href, scope, (next) => router.push(next));
                }
              }}
            >
              Try again
            </button>
          ) : null}
          {shown.href === null ? null : (
            <AppLink className="link sm" href={shown.href}>
              {shown.kind === "pending"
                ? "Continue without it"
                : "Continue without saving"}
            </AppLink>
          )}
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            onClick={() => setNotice(null)}
          >
            Stay here
          </button>
        </p>
      </Alert>
    </div>
  );
}

// The quiet indicator: "Saving…", "Saved", "Couldn't save — retry", or
// that changes are kept for when the section is left.
export function AutosaveIndicator() {
  const { status: now, dirty } = useRegistry();
  const [retrying, setRetrying] = useState(false);
  let content: ReactNode = null;
  if (now === "saving" || retrying) {
    content = (
      <span className="rz-as-i" data-state="saving">
        Saving…
      </span>
    );
  } else if (now === "failed") {
    content = (
      <span className="rz-as-i" data-state="failed">
        Couldn&apos;t save —{" "}
        <button
          type="button"
          className="rz-as-retry"
          onClick={() => {
            setRetrying(true);
            void saveSection().finally(() => setRetrying(false));
          }}
        >
          retry
        </button>
      </span>
    );
  } else if (dirty) {
    content = (
      <span className="rz-as-i" data-state="dirty">
        Unsaved changes · saved when you continue
      </span>
    );
  } else if (now === "saved") {
    content = (
      <span className="rz-as-i" data-state="saved">
        Saved
      </span>
    );
  }
  return (
    <span className="rz-as" role="status" aria-live="polite">
      {content}
    </span>
  );
}
