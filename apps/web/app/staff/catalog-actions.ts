"use server";

// Server actions of the reference catalogs' management and the
// authenticator reset (DEV-001 release 6, pass 18c).
//
// The same rules as every staff configuration action (actions.ts): each
// first asks the step-up gate (a session that is not stepped up gets one
// fixed refusal and nothing is handed on), then hands the submitted form and
// this request's trusted ports to the application boundary
// (staff-catalogs.ts), which re-establishes the caller's fresh staff identity
// and capability before anything is sent; the database decides again at
// aal2. Next.js accepts these only as POST requests with its Server Action
// origin checks. The previous state is never read. After a change the pages
// it shows on are read afresh; an outcome that is unavailable, unconfirmed or
// not saved writes one log line naming the action and the outcome only.

import { revalidatePath } from "next/cache";

import {
  beginAuthenticatorEmailCheck,
  deleteJurisdiction,
  deletePracticeArea,
  renamePracticeArea,
  recordAuthenticatorPhoneCheck,
  renameSubcategory,
  resetAttorneyAuthenticator,
  verifyAuthenticatorEmailCode,
  type CatalogSources,
} from "../../src/application/staff-catalogs.ts";
import type { ConfigurationActionState } from "../../src/application/staff-configuration.ts";
import { STAFF_CATALOG_SOURCES } from "../../src/infrastructure/staff/staff-catalogs-adapter.ts";
import { logRequestEvent } from "../../src/infrastructure/observability/request-log.ts";
import { stepUpRefusal } from "../account/gate.ts";

type Operation = (
  sources: CatalogSources,
  formData: unknown,
) => Promise<ConfigurationActionState>;

const PAGES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  catalog: ["/staff/catalog", "/staff/catalog/[area]"],
  jurisdictions: [
    "/staff/jurisdictions",
    "/staff/jurisdictions/[jurisdiction]",
    "/staff/launch",
  ],
  attorneys: [
    "/staff/attorneys/[attorney]",
    "/staff/attorneys/[attorney]/authenticator",
  ],
});

async function run(
  name: string,
  operation: Operation,
  area: keyof typeof PAGES,
  formData: FormData,
): Promise<ConfigurationActionState> {
  const refusal = await stepUpRefusal("staff");
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation(STAFF_CATALOG_SOURCES, formData);
  if (
    state.status === "unavailable" ||
    state.status === "unconfirmed" ||
    state.status === "not-saved"
  ) {
    await logRequestEvent("warn", "staff_configuration.action_not_completed", {
      operation: name,
      outcome: state.status,
    });
  }
  if (state.status === "recorded" || state.status === "unchanged") {
    for (const path of PAGES[area]) {
      if (path.includes("[")) {
        revalidatePath(path, "page");
      } else {
        revalidatePath(path);
      }
    }
  }
  return state;
}

export async function renamePracticeAreaAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("renamePracticeArea", renamePracticeArea, "catalog", formData);
}

export async function renameSubcategoryAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("renameSubcategory", renameSubcategory, "catalog", formData);
}

export async function deletePracticeAreaAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("deletePracticeArea", deletePracticeArea, "catalog", formData);
}

export async function deleteJurisdictionAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "deleteJurisdiction",
    deleteJurisdiction,
    "jurisdictions",
    formData,
  );
}

export async function resetAttorneyAuthenticatorAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "resetAttorneyAuthenticator",
    resetAttorneyAuthenticator,
    "attorneys",
    formData,
  );
}

// DEV-001 release 6 (pass 18g; owner decision #54): the phone call-back
// with its source type, then the automated single-use email code (started,
// then checked); they replace the pass 18d single identity-check record.
export async function recordAuthenticatorPhoneCheckAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "recordAuthenticatorPhoneCheck",
    recordAuthenticatorPhoneCheck,
    "attorneys",
    formData,
  );
}

export async function beginAuthenticatorEmailCheckAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "beginAuthenticatorEmailCheck",
    beginAuthenticatorEmailCheck,
    "attorneys",
    formData,
  );
}

export async function verifyAuthenticatorEmailCodeAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "verifyAuthenticatorEmailCode",
    verifyAuthenticatorEmailCode,
    "attorneys",
    formData,
  );
}
