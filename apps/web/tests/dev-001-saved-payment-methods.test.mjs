// DEV-001: saved payment methods. Synthetic references only; the provider is
// a fake transport and the database a fake port.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  finishPaymentMethodSetup,
  PAYMENT_METHOD_CONSENT_VERSION,
  removePaymentMethod,
  resolvePaymentMethods,
  startPaymentMethodSetup,
} from "../src/application/payment-methods.ts";
import {
  createPaymentMethodProvider,
  setupSessionOf,
} from "../src/infrastructure/payments/stripe-payment-methods.ts";

const ENV = {
  ROSUNO_ENVIRONMENT_CLASS: "development",
  ROSUNO_STRIPE_SECRET_KEY: "sk_test_" + "a".repeat(30),
  ROSUNO_AUTH_PUBLIC_ORIGIN: "http://localhost:3000",
};
const CLIENT = "11111111-1111-4111-8111-111111111111";
const METHOD = "22222222-2222-4222-8222-222222222222";
const CARD = {
  id: "pm_1abc",
  object: "payment_method",
  type: "card",
  card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030 },
};
const session = (extra = {}) => ({
  id: "cs_test_1",
  object: "checkout.session",
  mode: "setup",
  status: "open",
  customer: "cus_1",
  url: "https://checkout.stripe.com/c/pay/cs_test_1",
  ...extra,
});

test("PM-1. the setup session reads strictly: setup mode, hosted url only, card facts only when complete", () => {
  assert.equal(setupSessionOf(session()).url.startsWith("https://checkout.stripe.com/"), true);
  assert.equal(setupSessionOf(session({ url: "https://evil.example/x" })).url, null);
  assert.equal(setupSessionOf(session({ mode: "payment" })), null);
  assert.equal(setupSessionOf(session({ status: "complete" })), null);
  const done = setupSessionOf(
    session({
      status: "complete",
      setup_intent: {
        object: "setup_intent",
        status: "succeeded",
        payment_method: CARD,
      },
    }),
  );
  assert.deepEqual(done.method, {
    reference: "pm_1abc",
    brand: "visa",
    last4: "4242",
    expMonth: 12,
    expYear: 2030,
  });
  for (const bad of [
    { ...CARD, type: "us_bank_account" },
    { ...CARD, card: { ...CARD.card, last4: "42" } },
    { ...CARD, card: { ...CARD.card, exp_month: 13 } },
  ]) {
    assert.equal(
      setupSessionOf(
        session({
          status: "complete",
          setup_intent: {
            object: "setup_intent",
            status: "succeeded",
            payment_method: bad,
          },
        }),
      ),
      null,
    );
  }
});

test("PM-2. the provider sends a setup-mode session with no card data and no personal detail, with its idempotency key", async () => {
  const calls = [];
  const transport = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(session()), { status: 200 });
  };
  const provider = createPaymentMethodProvider({
    environment: ENV,
    transport,
  });
  const result = await provider.createSetupSession("cus_1", "key-1");
  assert.equal(result.kind, "ok");
  const [call] = calls;
  assert.equal(call.url, "https://api.stripe.com/v1/checkout/sessions");
  assert.equal(call.init.headers["idempotency-key"], "key-1");
  const body = new URLSearchParams(call.init.body);
  assert.equal(body.get("mode"), "setup");
  assert.equal(body.get("customer"), "cus_1");
  assert.equal(body.get("payment_method_types[0]"), "card");
  assert.equal(
    body.get("success_url"),
    "http://localhost:3000/client/payments/methods?methods=returned",
  );
  assert.deepEqual([...body.keys()].sort(), [
    "cancel_url",
    "customer",
    "mode",
    "payment_method_types[0]",
    "success_url",
  ]);
  assert.equal((await provider.createSetupSession("bad id", "k")).kind, "rejected");
  assert.equal(createPaymentMethodProvider({ environment: {} }), null);
});

function world({ ctx, rows = [], answers = {}, kind = "client" } = {}) {
  const log = [];
  const port = {
    context: async () => ({
      kind: "rows",
      rows: [
        ctx ?? {
          customer_ref: null,
          pending_session_ref: null,
          active_methods: 0,
        },
      ],
    }),
    methods: async () => ({ kind: "rows", rows }),
    recordCustomer: async (ref) => (log.push(["customer", ref]), ref),
    begin: async (s, c) => (log.push(["begin", s, c]), answers.begin ?? "started"),
    complete: async (s, card) => (
      log.push(["complete", s, card.reference]),
      answers.complete ?? "added"
    ),
    close: async (s) => (log.push(["close", s]), "closed"),
    removalRef: async () => ({
      kind: "rows",
      rows: answers.removalRows ?? [{ provider_code: "stripe", method_ref: "pm_1abc" }],
    }),
    remove: async (id) => (log.push(["remove", id]), "removed"),
  };
  const provider = {
    createCustomer: async (k) => (log.push(["pcustomer", k]), { kind: "ok", value: "cus_1" }),
    createSetupSession: async (c, k) => (
      log.push(["psession", c, k.startsWith("rosuno-pm-setup-")]),
      answers.session ?? { kind: "ok", value: setupSessionOf(session()) }
    ),
    retrieveSetupSession: async () => answers.retrieve ?? { kind: "ok", value: setupSessionOf(session()) },
    detachMethod: async (r, k) => (log.push(["detach", r, k]), answers.detach ?? { kind: "ok", value: true }),
  };
  return {
    log,
    sources: {
      port: async () => port,
      provider: () => (answers.noProvider ? null : provider),
      newKey: () => "nonce",
      clientIntake: clientIntake(kind),
    },
  };
}

const SUBJECT = "33333333-3333-4333-8333-333333333333";
const USER = "44444444-4444-4444-8444-444444444444";
function clientIntake(kind = "client") {
  const rows = (list) => ({ kind: "rows", rows: list });
  return {
    session: { currentSubject: async () => (kind === "anon" ? null : SUBJECT) },
    contexts: {
      contextsOf: async () => (kind === "client" ? ["client"] : ["attorney"]),
    },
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
    }),
    writes: async () => ({}),
  };
}

test("PM-3. the migration keeps card data out, stores only references and display facts, and is audited, RLS-on and authenticated-only", () => {
  const sql = readFileSync(
    new URL(
      "../../../supabase/migrations/20261228030000_dev_001_saved_payment_methods.sql",
      import.meta.url,
    ),
    "utf8",
  );
  for (const table of [
    "client_payment_customers",
    "client_payment_method_setups",
    "client_saved_payment_methods",
  ]) {
    assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security;`));
    assert.match(
      sql,
      new RegExp(`revoke all on table public\\.${table} from public, anon, authenticated, service_role;`),
    );
  }
  assert.doesNotMatch(sql, /card_number|\bpan\b|cvc|cvv|fingerprint/i);
  const grants = [...sql.matchAll(/^grant execute on function public\.([a-z_]+)\(/gm)].map((m) => m[1]);
  const revokes = [...sql.matchAll(/^revoke all on function public\.([a-z_]+)\(/gm)].map((m) => m[1]);
  assert.equal(grants.length, 8);
  assert.deepEqual(revokes.sort(), grants.sort());
  assert.equal((sql.match(/security definer/g) ?? []).length, 8);
  assert.equal((sql.match(/set search_path = pg_catalog, pg_temp/g) ?? []).length, 8);
  assert.match(sql, /scheduling_audit\([\s\S]*client_payment_method\.consent/);
  assert.match(sql, /scheduling_audit\([\s\S]*client_payment_method\.remove/);
  assert.match(sql, />= 5 then/);
  assert.equal(PAYMENT_METHOD_CONSENT_VERSION, "pm-consent-1");
});

test("PM-4. without the explicit consent value nothing is created", async () => {
  const w = world();
  const state = await startPaymentMethodSetup(w.sources, new FormData());
  assert.equal(state.status, "consent-required");
  assert.deepEqual(w.log, []);
  const other = new FormData();
  other.set("consent", "on");
  assert.equal((await startPaymentMethodSetup(w.sources, other)).status, "consent-required");
  assert.deepEqual(w.log, []);
});

test("PM-5. consent first, then one customer, one hosted session and the recorded consent; the client is sent to the hosted page", async () => {
  const w = world();
  const form = new FormData();
  form.set("consent", "yes");
  const state = await startPaymentMethodSetup(w.sources, form);
  assert.deepEqual(state, {
    status: "redirect",
    url: "https://checkout.stripe.com/c/pay/cs_test_1",
  });
  assert.deepEqual(w.log, [
    ["pcustomer", `rosuno-pm-customer-${CLIENT}`],
    ["customer", "cus_1"],
    ["psession", "cus_1", true],
    ["begin", "cs_test_1", "pm-consent-1"],
  ]);
  // An existing customer is reused; at five cards nothing starts.
  const reuse = world({
    ctx: { customer_ref: "cus_9", pending_session_ref: null, active_methods: 1 },
  });
  await startPaymentMethodSetup(reuse.sources, form);
  assert.deepEqual(reuse.log[0], ["psession", "cus_9", true]);
  const full = world({
    ctx: { customer_ref: "cus_9", pending_session_ref: null, active_methods: 5 },
  });
  assert.equal((await startPaymentMethodSetup(full.sources, form)).status, "limit");
  assert.deepEqual(full.log, []);
  // No provider, or a non-client, creates nothing.
  assert.equal(
    (await startPaymentMethodSetup(world({ answers: { noProvider: true } }).sources, form)).status,
    "unavailable",
  );
  const attorney = world({ kind: "attorney" });
  assert.notEqual((await startPaymentMethodSetup(attorney.sources, form)).status, "redirect");
  assert.deepEqual(attorney.log, []);
});

test("PM-6. returning records the card the provider reports, only for the client's own pending setup and customer", async () => {
  const complete = setupSessionOf(
    session({
      status: "complete",
      setup_intent: { object: "setup_intent", status: "succeeded", payment_method: CARD },
    }),
  );
  const pending = { customer_ref: "cus_1", pending_session_ref: "cs_test_1", active_methods: 0 };
  const w = world({ ctx: pending, answers: { retrieve: { kind: "ok", value: complete } } });
  assert.equal((await finishPaymentMethodSetup(w.sources)).status, "added");
  assert.deepEqual(w.log, [["complete", "cs_test_1", "pm_1abc"]]);
  // A session of another customer is never recorded.
  const other = world({
    ctx: { ...pending, customer_ref: "cus_other" },
    answers: { retrieve: { kind: "ok", value: complete } },
  });
  assert.equal((await finishPaymentMethodSetup(other.sources)).status, "unavailable");
  assert.deepEqual(other.log, []);
  // Still open: left alone. Nothing pending: nothing done. Expired: closed.
  assert.equal((await finishPaymentMethodSetup(world({ ctx: pending }).sources)).status, "pending");
  assert.equal((await finishPaymentMethodSetup(world().sources)).status, "none");
  const expired = world({
    ctx: pending,
    answers: { retrieve: { kind: "ok", value: setupSessionOf(session({ status: "expired" })) } },
  });
  assert.equal((await finishPaymentMethodSetup(expired.sources)).status, "none");
  assert.deepEqual(expired.log, [["close", "cs_test_1"]]);
  // Over the limit: the provider's copy is detached, not left behind.
  const limit = world({
    ctx: pending,
    answers: { retrieve: { kind: "ok", value: complete }, complete: "limit" },
  });
  assert.equal((await finishPaymentMethodSetup(limit.sources)).status, "limit");
  assert.equal(limit.log.at(-1)[0], "detach");
});

test("PM-7. removing detaches at the provider first and marks removed only then", async () => {
  const form = new FormData();
  form.set("method", METHOD);
  const w = world();
  assert.equal((await removePaymentMethod(w.sources, form)).status, "removed");
  assert.deepEqual(w.log, [
    ["detach", "pm_1abc", `rosuno-pm-detach-${METHOD}`],
    ["remove", METHOD],
  ]);
  const gone = world({ answers: { detach: { kind: "not_found" } } });
  assert.equal((await removePaymentMethod(gone.sources, form)).status, "removed");
  const down = world({ answers: { detach: { kind: "failed" } } });
  assert.equal((await removePaymentMethod(down.sources, form)).status, "unavailable");
  assert.deepEqual(down.log, [["detach", "pm_1abc", `rosuno-pm-detach-${METHOD}`]]);
  const notMine = world({ answers: { removalRows: [] } });
  assert.equal((await removePaymentMethod(notMine.sources, form)).status, "invalid");
  assert.deepEqual(notMine.log, []);
  const bad = new FormData();
  bad.set("method", "x");
  assert.equal((await removePaymentMethod(w.sources, bad)).status, "invalid");
});

test("PM-8. the list reads strictly and offers adding only with a provider and under five cards", async () => {
  const row = {
    id: METHOD,
    brand: "visa",
    last4: "4242",
    exp_month: 12,
    exp_year: 2030,
    saved_at: "2026-12-01T10:00:00Z",
  };
  const view = await resolvePaymentMethods(world({ rows: [row] }).sources);
  assert.equal(view.status, "ready");
  assert.equal(view.methods[0].last4, "4242");
  assert.equal(view.canAdd, true);
  const noProvider = await resolvePaymentMethods(
    world({ rows: [row], answers: { noProvider: true } }).sources,
  );
  assert.equal(noProvider.canAdd, false);
  assert.equal(noProvider.providerAvailable, false);
  for (const bad of [{ ...row, last4: "42" }, { ...row, extra: 1 }, { ...row, exp_month: 0 }]) {
    assert.equal((await resolvePaymentMethods(world({ rows: [bad] }).sources)).status, "unavailable");
  }
  assert.equal((await resolvePaymentMethods(world({ kind: "anon" }).sources)).status, "sign-in-required");
});
