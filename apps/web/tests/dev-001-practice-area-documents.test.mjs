// DEV-001 pass 6: a practice-area request's supporting documents (pass 5's
// resource_begin_practice_area_document, attorney_detach_practice_area_document
// and the practice_area_document resource kind). The attorney uploads and
// removes documents within the requirements' maximum while the request is
// editable, and opens their own; verification staff open a submitted
// request's documents only through the database's authorization of that
// resource. Every account, request, resource and byte is synthetic test data.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  BEGIN_PRACTICE_AREA_DOCUMENT_OUTCOMES,
  detachPracticeAreaDocument,
  openPracticeAreaDocument,
  resolvePracticeAreaRequest,
  uploadPracticeAreaDocument,
} from "../src/application/practice-areas.ts";
import { RESOURCE_KINDS } from "../src/application/protected-resources.ts";
import {
  openStaffPracticeAreaDocument,
  resolveStaffPracticeAreaReview,
} from "../src/application/staff-practice-areas.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ACCOUNT = id(1);
const USER = id(2);
const PROFILE = id(3);
const J_A = id(10);
const AREA = id(20);
const REQUEST = id(50);
const OTHER_REQUEST = id(51);
const RESOURCE = id(70);
const RESOURCE_2 = id(71);
const T0 = "2026-11-29T12:00:00+00:00";
const T1 = "2026-11-29T12:05:00+00:00";
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

const requirements = (maxCount, required = false) => ({
  statement_required: false,
  questions: [],
  documents: { required, max_count: maxCount },
  acknowledgments: [],
});

const requestRow = (overrides = {}) => ({
  id: REQUEST,
  attorney_id: PROFILE,
  jurisdiction_id: J_A,
  practice_area_id: AREA,
  authorisation_id: null,
  origin: "supplemental",
  request_kind: "area",
  state: "draft",
  statement: null,
  answers: {},
  acknowledged_keys: [],
  subcategory_ids: [],
  requirements: requirements(2),
  requirements_policy_version_id: id(60),
  submitted_at: null,
  decided_at: null,
  created_at: T0,
  updated_at: T1,
  ...overrides,
});

const rows = (value) => ({ kind: "rows", rows: value });
const resourceAnswer = (outcome, value = null) => ({
  kind: "answer",
  outcome,
  value,
});

function world(options = {}) {
  const calls = [];
  const documents = options.documents ?? [];
  const resources = options.resources ?? [];
  const reads = {
    usersOf: async () =>
      rows([{ id: USER, auth_user_id: ACCOUNT, account_state: "active" }]),
    profilesOf: async () =>
      rows([
        {
          id: PROFILE,
          user_id: USER,
          display_name: "Synthetic Attorney",
          headline: null,
          bio: null,
          years_experience: 3,
          profile_state: "approved",
          created_at: T0,
          updated_at: T0,
        },
      ]),
    standing: async () => rows([]),
    requestsOf: async () => rows(options.requests ?? [requestRow()]),
    eventsOf: async () => rows([]),
    documentsOf: async (request) => {
      calls.push(["documentsOf", request]);
      return rows(documents);
    },
    documentResourcesOf: async (ids) => {
      calls.push(["documentResourcesOf", [...ids]]);
      return options.resourcesUnreadable
        ? { kind: "unreadable" }
        : rows(resources.filter((r) => ids.includes(r.id)));
    },
    licensesOf: async () => rows([{ jurisdiction_id: J_A }]),
    practiceAreas: async () =>
      rows([
        { id: AREA, code: "syn_area", name: "Synthetic area", active: true },
      ]),
    subcategories: async () => rows([]),
  };
  const writes = {
    save: async () => ({ kind: "unreadable" }),
    submit: async () => ({ kind: "unreadable" }),
    withdraw: async () => ({ kind: "unreadable" }),
    setSubcategory: async () => ({ kind: "unreadable" }),
    beginDocument: async (start) => {
      calls.push(["beginDocument", start]);
      return options.begin ?? resourceAnswer("created", RESOURCE);
    },
    detachDocument: async (...args) => {
      calls.push(["detachDocument", ...args]);
      return (
        options.detach ?? {
          kind: "outcome",
          outcome: "applied",
          requestId: null,
          updatedAt: null,
        }
      );
    },
  };
  const resourceCalls = {
    finalizeUpload: async (resource) => {
      calls.push(["finalizeUpload", resource]);
      return options.finalize ?? resourceAnswer("available");
    },
    abandonUpload: async (resource) => {
      calls.push(["abandonUpload", resource]);
      return resourceAnswer("rejected");
    },
    authorizeAccess: async (resource, kind) => {
      calls.push(["authorizeAccess", resource, kind]);
      return (
        options.access ??
        resourceAnswer("authorized", `resources/${resource}/original`)
      );
    },
  };
  const storage = {
    store: async (resource, bytes, type) => {
      calls.push(["store", resource, bytes.length, type]);
      return options.stored ?? true;
    },
    signedUrl: async (resource, disposition) => {
      calls.push(["signedUrl", resource, disposition]);
      return "https://synthetic.invalid/signed";
    },
  };
  return {
    calls,
    sources: {
      session: { currentSubject: async () => ACCOUNT },
      account: {
        currentAccount: async () => ({
          kind: "user",
          id: ACCOUNT,
          emailConfirmedAt: T0,
        }),
      },
      reads: async () => reads,
      directory: async () => ({
        jurisdictions: async () =>
          rows([
            {
              id: J_A,
              code: "SYN_A",
              name: "Synthetic A",
              lifecycle_state: "staged",
            },
          ]),
      }),
      writes: async () => writes,
      resources: async () => resourceCalls,
      storage: async () => storage,
      digest: async () => `sha256:${"a".repeat(64)}`,
    },
  };
}

function uploadForm(file = new Blob([PDF], { type: "application/pdf" })) {
  const data = new FormData();
  data.append("request", REQUEST);
  data.append("document", file);
  return data;
}

test("PD-1. the request view lists documents with their stored state; only available ones count, and uploads stop at the maximum", async () => {
  const documents = [
    { resource_id: RESOURCE, created_at: T0 },
    { resource_id: RESOURCE_2, created_at: T1 },
  ];
  const resources = [
    {
      id: RESOURCE,
      mime_type: "application/pdf",
      byte_size: 1200,
      visibility_state: "available",
    },
    {
      id: RESOURCE_2,
      mime_type: "image/png",
      byte_size: 10,
      visibility_state: "rejected",
    },
  ];
  const { sources } = world({ documents, resources });
  const view = await resolvePracticeAreaRequest(sources, REQUEST);
  assert.equal(view.status, "ready");
  assert.deepEqual(
    view.documents.map((d) => [d.resourceId, d.state, d.mimeType, d.byteSize]),
    [
      [RESOURCE, "available", "application/pdf", 1200],
      [RESOURCE_2, "rejected", "image/png", 10],
    ],
  );
  // One stored, one rejected: room for one more of two.
  assert.equal(view.documentsMax, 2);
  assert.equal(view.canUpload, true);
  const full = await resolvePracticeAreaRequest(
    world({
      documents,
      resources: resources.map((r) => ({ ...r, visibility_state: "pending" })),
    }).sources,
    REQUEST,
  );
  assert.equal(full.canUpload, false);
  // A request whose requirements accept no document never offers an upload.
  const none = await resolvePracticeAreaRequest(
    world({ requests: [requestRow({ requirements: requirements(0) })] })
      .sources,
    REQUEST,
  );
  assert.equal(none.canUpload, false);
  // A required document that is only pending is still a gap.
  const pending = await resolvePracticeAreaRequest(
    world({
      requests: [requestRow({ requirements: requirements(2, true) })],
      documents: [documents[0]],
      resources: [{ ...resources[0], visibility_state: "pending" }],
    }).sources,
    REQUEST,
  );
  assert.ok(pending.gaps.some((g) => g.kind === "documents"));
  // An unreadable state lists the documents as unknown and offers no upload.
  const unknown = await resolvePracticeAreaRequest(
    world({ documents, resources, resourcesUnreadable: true }).sources,
    REQUEST,
  );
  assert.deepEqual(
    unknown.documents.map((d) => d.state),
    ["unknown", "unknown"],
  );
  assert.equal(unknown.canUpload, false);
  // A submitted request is not editable: no upload.
  const submitted = await resolvePracticeAreaRequest(
    world({ requests: [requestRow({ state: "submitted", submitted_at: T1 })] })
      .sources,
    REQUEST,
  );
  assert.equal(submitted.canUpload, false);
});

test("PD-2. an upload checks the file's own bytes, starts the resource for the stored request, stores and completes it", async () => {
  const { sources, calls } = world();
  const state = await uploadPracticeAreaDocument(sources, uploadForm());
  assert.deepEqual(state, { status: "document", result: "uploaded" });
  assert.deepEqual(
    calls.filter(([name]) => name !== "documentsOf"),
    [
      [
        "beginDocument",
        {
          requestId: REQUEST,
          mimeType: "application/pdf",
          byteSize: PDF.length,
          contentDigest: `sha256:${"a".repeat(64)}`,
        },
      ],
      ["store", RESOURCE, PDF.length, "application/pdf"],
      ["finalizeUpload", RESOURCE],
    ],
  );
});

test("PD-3. a file that is not a PDF, PNG or JPEG, empty or too large is refused before anything is sent", async () => {
  for (const file of [
    new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])], {
      type: "application/pdf",
    }),
    new Blob([], { type: "application/pdf" }),
    new Blob([new Uint8Array(1_000_001)], { type: "application/pdf" }),
    "text instead of a file",
  ]) {
    const { sources, calls } = world();
    const state = await uploadPracticeAreaDocument(sources, uploadForm(file));
    assert.equal(state.status, "invalid");
    assert.deepEqual(Object.keys(state.errors), ["document"]);
    assert.equal(
      calls.some(([name]) => name === "beginDocument"),
      false,
    );
  }
});

test("PD-4. a request not the attorney's own, a locked request and the database's refusals are reported; a failed store is abandoned", async () => {
  const foreign = world();
  const data = uploadForm();
  data.set("request", OTHER_REQUEST);
  assert.equal(
    (await uploadPracticeAreaDocument(foreign.sources, data)).status,
    "denied",
  );
  const locked = world({
    requests: [requestRow({ state: "under_review", submitted_at: T1 })],
  });
  const lockedState = await uploadPracticeAreaDocument(
    locked.sources,
    uploadForm(),
  );
  assert.equal(lockedState.outcome, "locked");
  assert.equal(
    locked.calls.some(([name]) => name === "beginDocument"),
    false,
  );
  for (const [outcome, status] of [
    ["denied", "denied"],
    ["invalid", "invalid"],
    ["locked", "outcome"],
  ]) {
    const w = world({ begin: resourceAnswer(outcome) });
    assert.equal(
      (await uploadPracticeAreaDocument(w.sources, uploadForm())).status,
      status,
      outcome,
    );
    assert.equal(
      w.calls.some(([name]) => name === "store"),
      false,
    );
  }
  const notStored = world({ stored: false });
  assert.deepEqual(
    await uploadPracticeAreaDocument(notStored.sources, uploadForm()),
    { status: "document", result: "upload_failed" },
  );
  assert.ok(
    notStored.calls.some(
      ([name, resource]) => name === "abandonUpload" && resource === RESOURCE,
    ),
  );
  assert.equal(
    (
      await uploadPracticeAreaDocument(
        world({ begin: { kind: "unreadable" } }).sources,
        uploadForm(),
      )
    ).outcome,
    "unknown",
  );
  assert.deepEqual(BEGIN_PRACTICE_AREA_DOCUMENT_OUTCOMES, [
    "created",
    "invalid",
    "denied",
    "locked",
  ]);
});

test("PD-5. detaching names only the attorney's own request and one resource; opening asks the database to authorize that resource", async () => {
  const { sources, calls } = world();
  const detach = new FormData();
  detach.append("request", REQUEST);
  detach.append("resource", RESOURCE);
  const detached = await detachPracticeAreaDocument(sources, detach);
  assert.equal(detached.outcome, "applied");
  assert.deepEqual(calls.at(-1), ["detachDocument", REQUEST, RESOURCE]);
  const bad = new FormData();
  bad.append("request", REQUEST);
  bad.append("resource", "not-a-uuid");
  assert.equal(
    (await detachPracticeAreaDocument(sources, bad)).status,
    "unavailable",
  );
  const open = new FormData();
  open.append("resource", RESOURCE);
  assert.deepEqual(await openPracticeAreaDocument(sources, open), {
    status: "download",
    url: "https://synthetic.invalid/signed",
  });
  assert.deepEqual(calls.slice(-2), [
    ["authorizeAccess", RESOURCE, "practice_area_document"],
    ["signedUrl", RESOURCE, "attachment"],
  ]);
  const refused = world({ access: resourceAnswer("refused") });
  assert.equal(
    (await openPracticeAreaDocument(refused.sources, open)).status,
    "denied",
  );
  assert.equal(
    refused.calls.some(([name]) => name === "signedUrl"),
    false,
  );
  // A path other than the resource's own is never signed.
  const elsewhere = world({
    access: resourceAnswer("authorized", `resources/${RESOURCE_2}/original`),
  });
  assert.equal(
    (await openPracticeAreaDocument(elsewhere.sources, open)).status,
    "unavailable",
  );
  assert.ok(RESOURCE_KINDS.includes("practice_area_document"));
});

function staffWorld(options = {}) {
  const calls = [];
  const header = {
    authorisation_id: id(40),
    attorney_id: PROFILE,
    display_name: "Synthetic Attorney",
    profile_state: "approved",
    jurisdiction_id: J_A,
    jurisdiction_name: "Synthetic A",
    practice_area_id: AREA,
    practice_area_name: "Synthetic area",
    status: "requested",
    requested_at: T0,
    decided_at: null,
    effective_from: null,
    effective_until: null,
    updated_at: T0,
    approved_areas: [],
  };
  const reads = {
    usersOf: async () =>
      rows([{ id: USER, auth_user_id: ACCOUNT, account_state: "active" }]),
    staffProfilesOf: async () =>
      rows([{ id: id(90), user_id: USER, staff_state: "active" }]),
    queue: async () => rows([]),
    review: async () => rows([header]),
    requestsOf: async () =>
      rows(
        options.requests ?? [
          requestRow({
            authorisation_id: id(40),
            state: "submitted",
            submitted_at: T1,
          }),
        ],
      ),
    eventsOf: async () => rows([]),
    subcategoriesOf: async () => rows([]),
    selectionsOf: async () => rows([]),
    documentsOf: async (request) => {
      calls.push(["documentsOf", request]);
      return options.documentsUnreadable
        ? { kind: "unreadable" }
        : rows([{ resource_id: RESOURCE, created_at: T0 }]);
    },
  };
  return {
    calls,
    sources: {
      session: { currentSubject: async () => ACCOUNT },
      account: {
        currentAccount: async () => ({
          kind: "user",
          id: ACCOUNT,
          emailConfirmedAt: T0,
        }),
      },
      reads: async () => reads,
      writes: async () => null,
      clock: () => Date.parse(T1),
      resources: async () => ({
        authorizeAccess: async (resource, kind) => {
          calls.push(["authorizeAccess", resource, kind]);
          return (
            options.access ??
            resourceAnswer("authorized", `resources/${resource}/original`)
          );
        },
      }),
      storage: async () => ({
        signedUrl: async (resource, disposition) => {
          calls.push(["signedUrl", resource, disposition]);
          return "https://synthetic.invalid/signed";
        },
      }),
    },
  };
}

test("PD-6. the staff review lists a submitted request's documents; a draft's are never read; opening one is the database's decision", async () => {
  const { sources, calls } = staffWorld();
  const review = await resolveStaffPracticeAreaReview(sources, id(40));
  assert.equal(review.status, "ready");
  assert.deepEqual(review.documents[REQUEST], [
    { resourceId: RESOURCE, createdAt: T0 },
  ]);
  const draft = staffWorld({
    requests: [requestRow({ authorisation_id: id(40) })],
  });
  const draftReview = await resolveStaffPracticeAreaReview(
    draft.sources,
    id(40),
  );
  assert.deepEqual(draftReview.documents, {});
  assert.equal(
    draft.calls.some(([name]) => name === "documentsOf"),
    false,
  );
  const unreadable = await resolveStaffPracticeAreaReview(
    staffWorld({ documentsUnreadable: true }).sources,
    id(40),
  );
  assert.equal(unreadable.status, "ready");
  assert.equal(unreadable.documents, null);
  const open = new FormData();
  open.append("resource", RESOURCE);
  assert.deepEqual(await openStaffPracticeAreaDocument(sources, open), {
    status: "download",
    url: "https://synthetic.invalid/signed",
  });
  assert.deepEqual(calls.slice(-2), [
    ["authorizeAccess", RESOURCE, "practice_area_document"],
    ["signedUrl", RESOURCE, "attachment"],
  ]);
  for (const [outcome, expected] of [
    ["refused", { status: "denied" }],
    ["not_available", { status: "document", result: "not_available" }],
    ["held", { status: "document", result: "held" }],
  ]) {
    assert.deepEqual(
      await openStaffPracticeAreaDocument(
        staffWorld({ access: resourceAnswer(outcome) }).sources,
        open,
      ),
      expected,
      outcome,
    );
  }
});

test("PD-7. the forms post only the named fields, the pages render no inline style, and each action asks the step-up gate", () => {
  const forms = codeOf(read("app/attorney/practice-areas/forms.tsx"));
  for (const name of [
    "DocumentUploadForm",
    "DocumentDetachForm",
    "DocumentOpenForm",
  ]) {
    assert.match(forms, new RegExp(`export function ${name}\\(`));
  }
  assert.match(
    forms,
    /name="document"\n\s+type="file"\n\s+accept="application\/pdf,image\/png,image\/jpeg"/,
  );
  const actions = codeOf(read("app/attorney/practice-areas/actions.ts"));
  for (const name of ["uploadDocument", "detachDocument", "openDocument"]) {
    assert.match(
      actions,
      new RegExp(`export async function ${name}\\([\\s\\S]*?return gated\\(`),
    );
  }
  const staffActions = codeOf(
    read("app/staff/verification/practice-areas/actions.ts"),
  );
  assert.match(
    staffActions,
    /export async function openDocumentAction\([\s\S]*?return gated\(\(\) =>\n\s+openStaffPracticeAreaDocument\(STAFF_PRACTICE_AREA_SOURCES, formData\)/,
  );
  for (const file of [
    "app/attorney/practice-areas/forms.tsx",
    "app/attorney/practice-areas/requests/[request]/page.tsx",
    "app/staff/verification/practice-areas/forms.tsx",
    "app/staff/verification/practice-areas/[authorisation]/page.tsx",
  ]) {
    // LocalTime's own style prop (a format name) is not an inline style.
    assert.doesNotMatch(
      codeOf(read(file)).replace(/style="(?:datetime|day-time|date)"/g, ""),
      /\bstyle=|dangerouslySetInnerHTML/,
      file,
    );
  }
});
