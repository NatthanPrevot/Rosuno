"use server";

// Staff configuration server actions (MVP-001 S1).
//
// Each action hands the submitted form and this request's trusted ports to
// the application boundary, which re-establishes the caller's fresh staff
// identity and exact capability on the server before anything is sent, and
// decides a fixed outcome; the database decides again on every call. Next.js
// accepts these only as POST requests and applies its Server Action origin
// checks. The previous state comes back from the browser and is never read.
// After a change the configuration pages are read afresh. An outcome that is
// unavailable, unconfirmed, or not saved also writes one log line naming the
// action and the outcome, with nothing the caller submitted. MVP-001 S2:
// each action first asks the step-up gate; a session that is not stepped up
// gets one fixed refusal, and nothing is handed to the use case. The two
// operational job actions (retry, cancel) follow the same rules, and so does
// the MVP-001 S3 part 2 jurisdiction assessment review.

import { revalidatePath } from "next/cache";

import {
  addAuthorityReference,
  addMissingJurisdictions,
  cancelOperationalJob,
  changeCredentialOption,
  changeJurisdictionLifecycle,
  changePracticeAreaSubcategory,
  createCredentialOption,
  createDevelopmentTestConfiguration,
  createJurisdiction,
  createPolicyVersion,
  createPracticeArea,
  createPracticeAreaSubcategory,
  createServiceArea,
  decideAuthorityReference,
  defineLaunchGate,
  endPolicyVersion,
  grantCapability,
  grantLaunchAuthorization,
  moveCredentialOption,
  publishQuestionSet,
  recordLaunchGateEvaluation,
  retryOperationalJob,
  reviewJurisdictionAssessment,
  revisePolicyDraft,
  revokeCapability,
  revokeLaunchAuthorization,
  setPracticeAreaActive,
  setPracticeAreaPresentation,
  transitionPolicyVersion,
  type ConfigurationActionState,
  type ConfigurationSources,
  type DevelopmentTestState,
} from "../../src/application/staff-configuration.ts";
import { US_STATES_AND_DC } from "../../src/presentation/code-labels.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { logRequestEvent } from "../../src/infrastructure/observability/request-log.ts";
import { stepUpRefusal } from "../account/gate.ts";

// DEV-001: an operation answers a configuration state, or the development
// test configuration's own state (which also holds every configuration
// state).
type Operation<S extends DevelopmentTestState> = (
  sources: ConfigurationSources,
  formData: unknown,
) => Promise<S>;

const CHANGED = new Set<DevelopmentTestState["status"]>([
  "recorded",
  "unchanged",
  // DEV-001: the development test configuration ran to its end.
  "completed",
]);

const NOT_COMPLETED = new Set<DevelopmentTestState["status"]>([
  "unavailable",
  "unconfirmed",
  "not-saved",
]);

// The configuration pages a change can show up on.
const PAGES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  policies: ["/staff/policies", "/staff/policies/[version]"],
  jurisdictions: [
    "/staff/jurisdictions",
    "/staff/jurisdictions/[jurisdiction]",
    "/staff/launch",
    "/staff/launch/[jurisdiction]",
  ],
  catalog: ["/staff/catalog"],
  capabilities: ["/staff/capabilities", "/staff/capabilities/[member]"],
  intake: ["/staff/intake-configuration"],
  jobs: ["/staff/jobs"],
  review: ["/staff/jurisdiction-review"],
});

async function run<S extends DevelopmentTestState>(
  name: string,
  operation: Operation<S>,
  area: keyof typeof PAGES,
  formData: FormData,
): Promise<S | ConfigurationActionState> {
  const refusal = await stepUpRefusal("staff");
  if (refusal !== null) {
    return refusal;
  }
  const state = await operation(STAFF_CONFIGURATION_SOURCES, formData);
  if (NOT_COMPLETED.has(state.status)) {
    await logRequestEvent("warn", "staff_configuration.action_not_completed", {
      operation: name,
      outcome: state.status,
    });
  }
  if (CHANGED.has(state.status)) {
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

export async function createPolicyVersionAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("createPolicyVersion", createPolicyVersion, "policies", formData);
}

// DEV-001: the one-click development test configuration (development or
// staging only; the use case checks everything again).
export async function createDevelopmentTestConfigurationAction(
  _previous: DevelopmentTestState,
  formData: FormData,
): Promise<DevelopmentTestState> {
  return run(
    "createDevelopmentTestConfiguration",
    createDevelopmentTestConfiguration,
    "policies",
    formData,
  );
}

export async function revisePolicyDraftAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("revisePolicyDraft", revisePolicyDraft, "policies", formData);
}

export async function transitionPolicyVersionAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "transitionPolicyVersion",
    transitionPolicyVersion,
    "policies",
    formData,
  );
}

export async function endPolicyVersionAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("endPolicyVersion", endPolicyVersion, "policies", formData);
}

export async function addAuthorityReferenceAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "addAuthorityReference",
    addAuthorityReference,
    "policies",
    formData,
  );
}

export async function decideAuthorityReferenceAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "decideAuthorityReference",
    decideAuthorityReference,
    "policies",
    formData,
  );
}

export async function createJurisdictionAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "createJurisdiction",
    createJurisdiction,
    "jurisdictions",
    formData,
  );
}

// DEV-001 release 6 (pass 17c1): every missing state and the District of
// Columbia, each through the one staff jurisdiction write (the factual list
// is the presentation's; the use case checks it and the database decides
// each creation).
const addAllUsStates = (sources: ConfigurationSources, formData: unknown) =>
  addMissingJurisdictions(
    sources,
    formData,
    US_STATES_AND_DC.map((region) => ({
      code: region.code,
      name: region.name,
      regionType: region.type,
    })),
  );

export async function addAllUsStatesAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("addAllUsStates", addAllUsStates, "jurisdictions", formData);
}

// DEV-001 release 6 (pass 17c1): the credential option lists (licence types
// and types of cover), on the jurisdictions page.
export async function createCredentialOptionAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "createCredentialOption",
    createCredentialOption,
    "jurisdictions",
    formData,
  );
}

export async function changeCredentialOptionAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "changeCredentialOption",
    changeCredentialOption,
    "jurisdictions",
    formData,
  );
}

export async function moveCredentialOptionAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "moveCredentialOption",
    moveCredentialOption,
    "jurisdictions",
    formData,
  );
}

export async function changeJurisdictionLifecycleAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "changeJurisdictionLifecycle",
    changeJurisdictionLifecycle,
    "jurisdictions",
    formData,
  );
}

export async function createServiceAreaAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("createServiceArea", createServiceArea, "jurisdictions", formData);
}

export async function createPracticeAreaAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("createPracticeArea", createPracticeArea, "catalog", formData);
}

export async function setPracticeAreaActiveAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "setPracticeAreaActive",
    setPracticeAreaActive,
    "catalog",
    formData,
  );
}

// DEV-001 pass 6: the practice-area subcategory catalogue (pass 5 functions).
export async function createPracticeAreaSubcategoryAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "createPracticeAreaSubcategory",
    createPracticeAreaSubcategory,
    "catalog",
    formData,
  );
}

export async function changePracticeAreaSubcategoryAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "changePracticeAreaSubcategory",
    changePracticeAreaSubcategory,
    "catalog",
    formData,
  );
}

// DEV-001 pass 7: a practice area's home page copy (PASS6-SPEC §1.3).
export async function setPracticeAreaPresentationAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "setPracticeAreaPresentation",
    setPracticeAreaPresentation,
    "catalog",
    formData,
  );
}

export async function defineLaunchGateAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("defineLaunchGate", defineLaunchGate, "jurisdictions", formData);
}

export async function recordLaunchGateEvaluationAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "recordLaunchGateEvaluation",
    recordLaunchGateEvaluation,
    "jurisdictions",
    formData,
  );
}

export async function grantLaunchAuthorizationAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "grantLaunchAuthorization",
    grantLaunchAuthorization,
    "jurisdictions",
    formData,
  );
}

export async function revokeLaunchAuthorizationAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "revokeLaunchAuthorization",
    revokeLaunchAuthorization,
    "jurisdictions",
    formData,
  );
}

export async function grantCapabilityAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("grantCapability", grantCapability, "capabilities", formData);
}

export async function revokeCapabilityAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("revokeCapability", revokeCapability, "capabilities", formData);
}

export async function publishQuestionSetAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("publishQuestionSet", publishQuestionSet, "intake", formData);
}

export async function retryOperationalJobAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("retryOperationalJob", retryOperationalJob, "jobs", formData);
}

export async function cancelOperationalJobAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run("cancelOperationalJob", cancelOperationalJob, "jobs", formData);
}

// MVP-001 S3 part 2.
export async function reviewJurisdictionAssessmentAction(
  _previous: ConfigurationActionState,
  formData: FormData,
): Promise<ConfigurationActionState> {
  return run(
    "reviewJurisdictionAssessment",
    reviewJurisdictionAssessment,
    "review",
    formData,
  );
}
