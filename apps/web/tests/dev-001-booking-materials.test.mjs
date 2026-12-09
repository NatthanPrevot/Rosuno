// DEV-001: booking materials (the optional note, voice memo and documents of a
// Talk Now or scheduled booking, and the attorney's access after accepting).
//
// BM-1 the client's document list is read strictly and gated on the client's
// own Intake; BM-2 an upload is measured and recognized on the server, only
// for a draft Intake, and every database answer maps to a fixed state; BM-3
// the attorney's materials are shown only when the database says open and a
// resource is opened only if the open list names it; BM-4 the attestation and
// the staff switch check their input before any call; BM-5 the migration's
// tables are private and each function is granted to authenticated alone, and
// nothing is disclosed outside accepted Requests; BM-6 the surfaces are wired
// as designed (the booking review, the attorney page, the policy page).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  attestRequestMaterials,
  attorneyMaterialAccess,
  clientDocumentAccess,
  removeIntakeDocument,
  MAX_INTAKE_DOCUMENTS,
  resolveIntakeDocuments,
  resolveRequestMaterials,
  setMaterialDisclosure,
  uploadIntakeDocument,
} from "../src/application/request-materials.ts";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const migration = readFileSync(
  new URL(
    "../../../supabase/migrations/20261229010000_dev_001_booking_materials.sql",
    import.meta.url,
  ),
  "utf8",
);

const SUBJECT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const INTAKE = "44444444-4444-4444-8444-444444444444";
const RESOURCE = "55555555-5555-4555-8555-555555555555";
const REQUEST = "66666666-6666-4666-8666-666666666666";
const rows = (list) => ({ kind: "rows", rows: list });
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44,
  0x52, 0, 0, 0, 1,
]);

function clientSources({ state = "draft", port, calls, storage } = {}) {
  const log = [];
  const sources = {
    session: { currentSubject: async () => SUBJECT },
    contexts: { contextsOf: async () => ["client"] },
    account: {
      currentAccount: async () => ({
        kind: "user",
        id: SUBJECT,
        emailConfirmedAt: "2026-11-01T00:00:00Z",
      }),
    },
    reads: async () => ({
      usersOf: async () =>
        rows([{ id: USER, auth_user_id: SUBJECT, account_state: "active" }]),
      clientProfilesOf: async () => rows([{ id: CLIENT, user_id: USER }]),
      intakeOf: async () =>
        rows([
          {
            id: INTAKE,
            client_id: CLIENT,
            state,
            created_at: "2026-12-01T10:00:00Z",
            closed_at: null,
          },
        ]),
    }),
    writes: async () => ({}),
    port: async () =>
      port ?? {
        documents: async () => rows([]),
        limits: async () => rows([{ max_documents: 5, max_bytes: 1000000 }]),
        removeDocument: async (id) => {
          log.push(["remove", id]);
          return "removed";
        },
        beginDocument: async (start) => {
          log.push(["begin", start]);
          return { kind: "answer", outcome: "created", value: RESOURCE };
        },
      },
    resources: async () =>
      calls ?? {
        finalizeUpload: async () => ({
          kind: "answer",
          outcome: "available",
          value: null,
        }),
        abandonUpload: async () => ({
          kind: "answer",
          outcome: "rejected",
          value: null,
        }),
        authorizeAccess: async (id, kind) => {
          log.push(["authorize", id, kind]);
          return {
            kind: "answer",
            outcome: "authorized",
            value: `resources/${id}/original`,
          };
        },
      },
    storage: async () =>
      storage ?? {
        store: async () => true,
        signedUrl: async () => "https://storage.example/signed",
      },
    digest: async () => `sha256:${"a".repeat(64)}`,
  };
  return { sources, log };
}

const form = (entries) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    data.set(key, value);
  }
  return data;
};
const documentRow = (extra = {}) => ({
  resource_id: RESOURCE,
  mime_type: "application/pdf",
  byte_size: "1200",
  created_at: "2026-12-01T10:05:00Z",
  ...extra,
});

test("BM-1. the document list is the client's own Intake's, read strictly", async () => {
  const ok = clientSources({
    port: {
      documents: async () => rows([documentRow()]),
      limits: async () => rows([{ max_documents: 5, max_bytes: 1000000 }]),
    },
  });
  const view = await resolveIntakeDocuments(ok.sources, INTAKE);
  assert.equal(view.status, "ready");
  assert.equal(view.documents.length, 1);
  assert.equal(view.documents[0].byteSize, 1200);
  assert.equal(view.open, true);
  const sent = clientSources({
    state: "submitted",
    port: {
      documents: async () => rows([documentRow()]),
      limits: async () => rows([{ max_documents: 5, max_bytes: 1000000 }]),
    },
  });
  assert.equal(
    (await resolveIntakeDocuments(sent.sources, INTAKE)).open,
    false,
  );
  const extra = clientSources({
    port: {
      documents: async () => rows([documentRow({ path: "x" })]),
      limits: async () => rows([{ max_documents: 5, max_bytes: 1000000 }]),
    },
  });
  assert.equal(
    (await resolveIntakeDocuments(extra.sources, INTAKE)).status,
    "unavailable",
  );
  const odd = clientSources({
    port: {
      documents: async () => rows([documentRow({ mime_type: "text/html" })]),
      limits: async () => rows([{ max_documents: 5, max_bytes: 1000000 }]),
    },
  });
  assert.equal(
    (await resolveIntakeDocuments(odd.sources, INTAKE)).status,
    "unavailable",
  );
  const many = clientSources({
    port: {
      documents: async () =>
        rows(
          Array.from({ length: MAX_INTAKE_DOCUMENTS + 1 }, () => documentRow()),
        ),
      limits: async () => rows([{ max_documents: 5, max_bytes: 1000000 }]),
    },
  });
  assert.equal(
    (await resolveIntakeDocuments(many.sources, INTAKE)).status,
    "unavailable",
  );
  assert.equal(
    (await resolveIntakeDocuments(ok.sources, "not-a-uuid")).status,
    "not-found",
  );
});

test("BM-2. an upload is recognized from its bytes, only for a draft Intake, and each answer maps to a fixed state", async () => {
  const file = (bytes, name = "a.png") => new File([bytes], name);
  const good = clientSources();
  const saved = await uploadIntakeDocument(
    good.sources,
    form({ intake: INTAKE, document: file(PNG) }),
  );
  assert.equal(saved.status, "saved");
  const begin = good.log.find((entry) => entry[0] === "begin")[1];
  assert.equal(begin.mimeType, "image/png");
  assert.equal(begin.byteSize, PNG.length);
  // A page that claims to be an image is refused from its bytes.
  const html = clientSources();
  assert.equal(
    (
      await uploadIntakeDocument(
        html.sources,
        form({
          intake: INTAKE,
          document: file(new TextEncoder().encode("<html>"), "a.png"),
        }),
      )
    ).status,
    "unsupported-format",
  );
  assert.equal(html.log.length, 0);
  const big = clientSources();
  assert.equal(
    (
      await uploadIntakeDocument(
        big.sources,
        form({
          intake: INTAKE,
          document: file(new Uint8Array(1_000_001).fill(1)),
        }),
      )
    ).status,
    "too-large",
  );
  const sent = clientSources({ state: "submitted" });
  assert.equal(
    (
      await uploadIntakeDocument(
        sent.sources,
        form({ intake: INTAKE, document: file(PNG) }),
      )
    ).status,
    "not-editable",
  );
  assert.equal(sent.log.length, 0);
  for (const [outcome, status] of [
    ["rate_limited", "limit"],
    ["not_found", "not-found"],
    ["not_editable", "not-editable"],
  ]) {
    const refused = clientSources({
      port: {
        documents: async () => rows([]),
        limits: async () => rows([{ max_documents: 5, max_bytes: 1000000 }]),
        beginDocument: async () => ({ kind: "answer", outcome, value: null }),
      },
    });
    assert.equal(
      (
        await uploadIntakeDocument(
          refused.sources,
          form({ intake: INTAKE, document: file(PNG) }),
        )
      ).status,
      status,
    );
  }
  const noStorage = clientSources({
    storage: { store: async () => false, signedUrl: async () => null },
  });
  assert.equal(
    (
      await uploadIntakeDocument(
        noStorage.sources,
        form({ intake: INTAKE, document: file(PNG) }),
      )
    ).status,
    "unavailable",
  );
  // A lower configured byte ceiling is enforced before anything is begun.
  const small = clientSources({
    port: {
      documents: async () => rows([]),
      limits: async () => rows([{ max_documents: 2, max_bytes: 10 }]),
      beginDocument: async () => {
        throw new Error("not reached");
      },
    },
  });
  assert.equal(
    (
      await uploadIntakeDocument(
        small.sources,
        form({ intake: INTAKE, document: file(PNG) }),
      )
    ).status,
    "too-large",
  );
  // The limits in force come from the platform's policy and are read strictly.
  const two = clientSources({
    port: {
      documents: async () => rows([documentRow(), documentRow()]),
      limits: async () => rows([{ max_documents: 2, max_bytes: 5000 }]),
    },
  });
  const full = await resolveIntakeDocuments(two.sources, INTAKE);
  assert.equal(full.open, false);
  assert.equal(full.limits.maxDocuments, 2);
  assert.equal(full.limits.maxBytes, 5000);
  for (const bad of [
    { max_documents: 21, max_bytes: 1000 },
    { max_documents: 0, max_bytes: 1000 },
    { max_documents: 5, max_bytes: 1000001 },
    { max_documents: 5 },
  ]) {
    const odd = clientSources({
      port: {
        documents: async () => rows([]),
        limits: async () => rows([bad]),
      },
    });
    assert.equal(
      (await resolveIntakeDocuments(odd.sources, INTAKE)).status,
      "unavailable",
    );
  }
  // The client opens only a document of an Intake it owns.
  const open = clientSources();
  const access = await clientDocumentAccess(
    open.sources,
    form({ intake: INTAKE, resource: RESOURCE }),
  );
  assert.equal(access.status, "ready");
  assert.deepEqual(
    open.log.find((entry) => entry[0] === "authorize"),
    ["authorize", RESOURCE, "intake_document"],
  );
});

function attorneySources({ state, materials, calls } = {}) {
  const log = [];
  return {
    log,
    sources: {
      session: { currentSubject: async () => SUBJECT },
      attorney: {
        principalOf: async () => ({
          contexts: ["attorney"],
          stage: "approved",
        }),
      },
      port: async () => ({
        state: async () =>
          rows(
            state === undefined
              ? []
              : [
                  {
                    state,
                    attestation_version: "v1",
                    attested_at:
                      state === "open" ? "2026-12-02T10:00:00Z" : null,
                  },
                ],
          ),
        materials: async () => {
          log.push("materials");
          return rows(materials ?? []);
        },
        attest: async (request, version) => {
          log.push(["attest", request, version]);
          return "attested";
        },
      }),
      resources: async () =>
        calls ?? {
          authorizeAccess: async (id, kind) => {
            log.push(["authorize", id, kind]);
            return {
              kind: "answer",
              outcome: "authorized",
              value: `resources/${id}/original`,
            };
          },
        },
      storage: async () => ({
        store: async () => true,
        signedUrl: async () => "https://storage.example/signed",
      }),
    },
  };
}
const material = (extra) => ({
  kind: "document",
  resource_id: RESOURCE,
  mime_type: "application/pdf",
  byte_size: "900",
  duration_seconds: null,
  body: null,
  ...extra,
});

test("BM-3. materials are read only when the database says open, and a resource opens only if the list names it", async () => {
  const locked = attorneySources({ state: "locked" });
  const lockedView = await resolveRequestMaterials(locked.sources, REQUEST);
  assert.equal(lockedView.state, "locked");
  assert.deepEqual(lockedView.materials, []);
  assert.equal(locked.log.includes("materials"), false);
  const none = attorneySources();
  assert.equal(
    (await resolveRequestMaterials(none.sources, REQUEST)).status,
    "not-found",
  );
  const needs = attorneySources({ state: "attestation_required" });
  const needsView = await resolveRequestMaterials(needs.sources, REQUEST);
  assert.equal(needsView.state, "attestation_required");
  assert.equal(needs.log.includes("materials"), false);
  const open = attorneySources({
    state: "open",
    materials: [
      material({
        kind: "message",
        resource_id: null,
        mime_type: null,
        byte_size: null,
        body: "Please call after 5.",
      }),
      material(),
    ],
  });
  const view = await resolveRequestMaterials(open.sources, REQUEST);
  assert.equal(view.state, "open");
  assert.equal(view.materials.length, 2);
  const other = "77777777-7777-4777-8777-777777777777";
  assert.equal(
    (
      await attorneyMaterialAccess(
        open.sources,
        form({ request: REQUEST, resource: other, kind: "intake_document" }),
      )
    ).status,
    "not-found",
  );
  assert.equal(
    open.log.some((e) => e[0] === "authorize"),
    false,
  );
  const opened = await attorneyMaterialAccess(
    open.sources,
    form({ request: REQUEST, resource: RESOURCE, kind: "intake_document" }),
  );
  assert.equal(opened.status, "ready");
  // A voice memo id cannot be opened as a document.
  assert.equal(
    (
      await attorneyMaterialAccess(
        open.sources,
        form({ request: REQUEST, resource: RESOURCE, kind: "voice_memo" }),
      )
    ).status,
    "not-found",
  );
  // A locked Request opens nothing.
  assert.equal(
    (
      await attorneyMaterialAccess(
        locked.sources,
        form({ request: REQUEST, resource: RESOURCE, kind: "intake_document" }),
      )
    ).status,
    "not-found",
  );
});

test("BM-4. the attestation and the staff switch check their input before any call", async () => {
  const a = attorneySources({ state: "attestation_required" });
  for (const entries of [
    { request: REQUEST, version: "v1" },
    { request: REQUEST, version: "V 1!", confirm: "yes" },
    { request: "x", version: "v1", confirm: "yes" },
  ]) {
    assert.equal(
      (await attestRequestMaterials(a.sources, form(entries))).status,
      "invalid",
    );
  }
  assert.equal(a.log.length, 0);
  assert.equal(
    (
      await attestRequestMaterials(
        a.sources,
        form({ request: REQUEST, version: "v1", confirm: "yes" }),
      )
    ).status,
    "attested",
  );
  const staff = {
    staff: {},
    port: async () => {
      throw new Error("no call");
    },
  };
  for (const entries of [
    { mode: "enable" },
    { mode: "enable", version: "Bad Version" },
    { mode: "other" },
  ]) {
    assert.equal(
      (await setMaterialDisclosure(staff, form(entries))).status,
      "invalid",
    );
  }
});

test("BM-5. the migration's tables are private, each function is granted to authenticated alone, and disclosure needs an accepted Request", () => {
  for (const table of [
    "request_material_disclosure",
    "request_material_attestations",
  ]) {
    assert.match(
      migration,
      new RegExp(`alter table public\\.${table} enable row level security`),
    );
    assert.match(
      migration,
      new RegExp(
        `revoke all on table public\\.${table} from public, anon, authenticated, service_role`,
      ),
    );
  }
  for (const name of [
    "intake_document_begin",
    "client_intake_documents",
    "attorney_request_materials_state",
    "attorney_request_materials",
    "attorney_attest_request_materials",
    "staff_request_material_disclosure",
    "staff_set_request_material_disclosure",
  ]) {
    assert.match(
      migration,
      new RegExp(
        `revoke all on function public\\.${name}\\([^)]*\\) from public, anon, authenticated, service_role`,
      ),
      name,
    );
    assert.match(
      migration,
      new RegExp(
        `grant execute on function public\\.${name}\\([^)]*\\) to authenticated`,
      ),
      name,
    );
  }
  assert.match(migration, /enabled boolean not null default false/);
  assert.match(migration, /r\.state = 'accepted'/);
  assert.match(migration, /scheduling_audit\(/);
});

test("BM-6. the surfaces are wired as designed", () => {
  const review = read("app/client/requests/new/page.tsx");
  assert.match(review, /<RequestDocumentsSection/);
  assert.match(review, /<RequestVoiceMemo/);
  const attorney = read("app/attorney/requests/[request]/page.tsx");
  assert.match(attorney, /<ClientMaterials requestId=\{record\.id\} \/>/);
  assert.doesNotMatch(attorney, /Disclosure rule pending/);
  assert.match(read("app/staff/policies/page.tsx"), /<DisclosureForm/);
  assert.match(
    read("src/application/protected-resources.ts"),
    /"intake_document"/,
  );
});

test("BM-7. a client removes a document only while the matter is a draft, with explicit confirmation", async () => {
  const good = clientSources();
  const removed = await removeIntakeDocument(
    good.sources,
    form({ intake: INTAKE, resource: RESOURCE, confirm: "yes" }),
  );
  assert.equal(removed.status, "removed");
  assert.deepEqual(
    good.log.find((e) => e[0] === "remove"),
    ["remove", RESOURCE],
  );
  const unconfirmed = clientSources();
  assert.equal(
    (
      await removeIntakeDocument(
        unconfirmed.sources,
        form({ intake: INTAKE, resource: RESOURCE }),
      )
    ).status,
    "not-found",
  );
  assert.equal(unconfirmed.log.length, 0);
  const sent = clientSources({ state: "submitted" });
  assert.equal(
    (
      await removeIntakeDocument(
        sent.sources,
        form({ intake: INTAKE, resource: RESOURCE, confirm: "yes" }),
      )
    ).status,
    "not-editable",
  );
  assert.equal(sent.log.length, 0);
  for (const [outcome, status] of [
    ["unchanged", "removed"],
    ["not_found", "not-found"],
    ["not_editable", "not-editable"],
    ["unreadable", "unavailable"],
  ]) {
    const answer = clientSources({
      port: {
        documents: async () => rows([]),
        limits: async () => rows([{ max_documents: 5, max_bytes: 1000000 }]),
        removeDocument: async () => outcome,
      },
    });
    assert.equal(
      (
        await removeIntakeDocument(
          answer.sources,
          form({ intake: INTAKE, resource: RESOURCE, confirm: "yes" }),
        )
      ).status,
      status,
    );
  }
});

test("BM-8. the document policy migration keeps the ceilings, the append-only removal record and the grants", () => {
  const sql = readFileSync(
    new URL(
      "../../../supabase/migrations/20261229040000_dev_001_document_policy_removal.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    sql,
    /max_documents integer not null default 5 check \(max_documents between 1 and 20\)/,
  );
  assert.match(
    sql,
    /max_bytes integer not null default 1000000 check \(max_bytes between 1 and 1000000\)/,
  );
  assert.match(sql, /intake_document_removals rows are append-only/);
  assert.match(sql, /resources_kind_context_v4_check/);
  assert.match(
    sql,
    /has_staff_capability\('manage_policy_configuration', null, false\)/,
  );
  for (const signature of [
    "intake_document_limits()",
    "staff_intake_document_policy()",
    "staff_set_intake_document_policy(integer, integer)",
    "intake_document_remove(uuid)",
  ]) {
    assert.ok(
      sql.includes(
        `revoke all on function public.${signature} from public, anon, authenticated, service_role;`,
      ),
      signature,
    );
    assert.ok(
      sql.includes(
        `grant execute on function public.${signature} to authenticated;`,
      ),
      signature,
    );
  }
  assert.match(
    sql,
    /alter table public\.intake_document_policy enable row level security/,
  );
  assert.match(
    sql,
    /alter table public\.intake_document_removals enable row level security/,
  );
  assert.doesNotMatch(sql, /delete from public\.resources/);
});
