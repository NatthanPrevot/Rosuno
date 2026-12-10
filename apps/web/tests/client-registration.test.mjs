// Targeted P2-006 Client registration and email confirmation tests.
//
// The application orchestration runs against isolated, synthetic in-memory
// Auth, session, and database stand-ins with fixed synthetic times. The
// server-only provisioning adapter runs through the installed supabase-js
// client against a synthetic in-memory HTTP API, so the requests it would
// send are checked as sent. The confirmation route handler is imported and
// called directly with standard requests; its provider wiring needs the
// Next.js request runtime, so it is held to source contracts, as are the
// sign-up page and server action. No real provider, account, credential,
// email, network, or database is contacted, and every value here is
// synthetic test data.
//
// DEV-001 release 6 (pass 17b2) re-pin: the public pages moved into the
// app/(public) route group (their addresses unchanged); every page path
// pinned here names its file there, exactly as before.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import { types } from "node:util";

import { createClient } from "@supabase/supabase-js";

import * as registration from "../src/application/client-registration.ts";
import {
  createConfirmationDispatch,
  createRegistrationProvisioning,
} from "../src/infrastructure/identity/registration-provisioning.ts";
import * as confirmRoute from "../app/auth/confirm/route.ts";

const {
  INITIAL_REGISTRATION_STATE,
  NO_TRUSTED_ABUSE_CONTROL,
  confirmRegistrationEmail,
  registerClientAccount,
  resumeRegistration,
  validateRegistration,
} = registration;

const appRoot = new URL("../", import.meta.url);

function read(relativePath) {
  return readFileSync(new URL(relativePath, appRoot), "utf8");
}

function filesIn(directory) {
  return readdirSync(new URL(directory, appRoot), { recursive: true })
    .map((file) => `${directory}${file.replaceAll("\\", "/")}`)
    .filter((file) => statSync(new URL(file, appRoot)).isFile())
    .sort();
}

function importsOf(source) {
  return [
    ...source.matchAll(
      /^\s*import\s+(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm,
    ),
  ].map((match) => match[1]);
}

// Source without its comments.
function codeOf(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*\n/gm, "")
    .replace(/\s\/\/ .*$/gm, "");
}

function ownData(value) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  assert.equal(types.isProxy(value), false);
  return [
    Object.getPrototypeOf(value),
    ...Reflect.ownKeys(value).map((key) => [key, ownData(value[key])]),
  ];
}

function assertFrozenData(value) {
  if (value === null || typeof value !== "object") {
    return;
  }
  assert.ok(Object.isFrozen(value));
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    assert.ok(Object.hasOwn(descriptor, "value"), String(key));
    assertFrozenData(descriptor.value);
  }
}

function assertExactly(actual, expected) {
  assert.deepEqual(actual, expected);
  assert.deepEqual(ownData(actual), ownData(expected));
  assertFrozenData(actual);
}

// Synthetic, test-only values. None is a real account, address, or
// credential.
const EMAIL = "applicant@synthetic.invalid";
const PHRASE = "synthetic phrase 7f3a";
const CONFIRMED_AT = "2026-10-17T00:00:00Z";
const DETAIL = "internal 7f3a";
const ORIGIN = "https://app.synthetic.invalid";
const LINK_HASH = "5f".repeat(28);

const SUBMITTED = { status: "submitted" };
const UNAVAILABLE = { status: "unavailable" };

function form(entries) {
  const data = new FormData();
  for (const [name, value] of entries) {
    data.append(name, value);
  }
  return data;
}

// DEV-001: the sign-up form's own fields beyond the credentials (the owner's
// UI/UX design, Auth sign-up): the first and last names, which make the
// account's display name, and the required Terms and Privacy acknowledgment.
// The registration path hint is absent here, so it is the default client
// path; tests/dev-001-workspace-routing.test.mjs covers these fields and
// the hint.
const FIRST_NAME = "Synthetic";
const LAST_NAME = "Applicant";
const DISPLAY_NAME = `${FIRST_NAME} ${LAST_NAME}`;
const DETAILS = Object.freeze([
  ["first_name", FIRST_NAME],
  ["last_name", LAST_NAME],
  ["agreement", "accepted"],
]);

const validForm = (extra = []) =>
  form([
    ["email", EMAIL],
    ["password", PHRASE],
    ["confirm_password", PHRASE],
    ...DETAILS,
    ...extra,
  ]);

const formFor = (phrase, confirmation = phrase) =>
  form([
    ["email", EMAIL],
    ["password", phrase],
    ["confirm_password", confirmation],
    ...DETAILS,
  ]);

function assertNothingLeaks(value, secrets = [PHRASE, EMAIL, LINK_HASH]) {
  const serialized = JSON.stringify(ownData(value), (_key, item) =>
    typeof item === "symbol" ? String(item) : item,
  );
  for (const secret of [...secrets, "7f3a", "synthetic"]) {
    assert.equal(serialized.includes(secret), false, secret);
  }
}

function uuid(sequence) {
  return `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
}

// In-memory stand-in for the Auth Admin API, the users and client_profiles
// tables, and the signup confirmation request. Like the real provider it
// stores addresses in lower case and refuses a duplicate address. Every
// call is recorded in order.
function syntheticBackend({ maxPasswordBytes = Infinity } = {}) {
  const calls = [];
  const accounts = new Map();
  const users = [];
  const profiles = [];
  const displayNames = new Map();
  let sequence = 0;
  const rows = (list) => ({
    kind: "rows",
    rows: list.map((row) => ({ ...row })),
  });
  const provisioning = {
    createAccount: async (...args) => {
      calls.push(["createAccount", ...args]);
      const [{ email, password }] = args;
      const stored = email.toLowerCase();
      if ([...accounts.values()].some((entry) => entry.email === stored)) {
        return { kind: "rejected" };
      }
      if (Buffer.byteLength(password, "utf8") > maxPasswordBytes) {
        return { kind: "rejected" };
      }
      sequence += 1;
      const account = {
        id: uuid(sequence),
        email: stored,
        emailConfirmedAt: undefined,
      };
      accounts.set(account.id, account);
      return { kind: "created", account: { ...account } };
    },
    readAccount: async (accountId) => {
      calls.push(["readAccount", accountId]);
      const account = accounts.get(accountId);
      return account === undefined
        ? { kind: "unreadable" }
        : { kind: "account", account: { ...account } };
    },
    usersOf: async (accountId) => {
      calls.push(["usersOf", accountId]);
      return rows(users.filter((user) => user.auth_user_id === accountId));
    },
    // DEV-001: the insert also records the display name; like the real
    // provisioning it answers only the User columns it selects.
    insertPendingUser: async (accountId, ...rest) => {
      calls.push(["insertPendingUser", accountId, ...rest]);
      if (users.some((user) => user.auth_user_id === accountId)) {
        return { kind: "unreadable" };
      }
      sequence += 1;
      const user = {
        id: uuid(1000 + sequence),
        auth_user_id: accountId,
        account_state: "pending_verification",
      };
      users.push(user);
      displayNames.set(user.id, rest[0]);
      return rows([user]);
    },
    clientProfilesOf: async (userId) => {
      calls.push(["clientProfilesOf", userId]);
      return rows(profiles.filter((profile) => profile.user_id === userId));
    },
    insertClientProfile: async (userId) => {
      calls.push(["insertClientProfile", userId]);
      if (profiles.some((profile) => profile.user_id === userId)) {
        return { kind: "unreadable" };
      }
      sequence += 1;
      const profile = { id: uuid(2000 + sequence), user_id: userId };
      profiles.push(profile);
      return rows([profile]);
    },
    activatePendingUser: async (userId, accountId) => {
      calls.push(["activatePendingUser", userId, accountId]);
      const matched = users.filter(
        (user) =>
          user.id === userId &&
          user.auth_user_id === accountId &&
          user.account_state === "pending_verification",
      );
      for (const user of matched) {
        user.account_state = "active";
      }
      return rows(matched);
    },
  };
  const dispatch = {
    requestSignupConfirmation: async (...args) => {
      calls.push(["requestSignupConfirmation", ...args]);
      return true;
    },
  };
  return {
    calls,
    accounts,
    users,
    profiles,
    displayNames,
    provisioning,
    dispatch,
    names: () => calls.map((call) => call[0]),
  };
}

// An abuse-control stand-in answering one fixed decision, recording what it
// was asked.
function abuseControl(decision) {
  const asked = [];
  return {
    asked,
    control: {
      decide: async (...args) => {
        asked.push(args);
        if (decision instanceof Error) {
          throw decision;
        }
        return decision;
      },
    },
  };
}

// The gate allows unless a decision is given, including an explicit
// undefined.
function sourcesOver(backend, ...decision) {
  const gate = abuseControl(decision.length === 0 ? "allow" : decision[0]);
  const built = { provisioning: 0, dispatch: 0 };
  return {
    gate,
    built,
    sources: {
      abuseControl: gate.control,
      provisioning: async () => {
        built.provisioning += 1;
        return backend.provisioning;
      },
      dispatch: async () => {
        built.dispatch += 1;
        return backend.dispatch;
      },
    },
  };
}

const PRIVILEGED_WRITES = [
  "createAccount",
  "insertPendingUser",
  "insertClientProfile",
  "activatePendingUser",
];

function writesIn(backend) {
  return backend.names().filter((name) => PRIVILEGED_WRITES.includes(name));
}

// Registers EMAIL through the full flow and returns the backend holding the
// complete pending pair, and its account id.
async function registered() {
  const backend = syntheticBackend();
  const { sources } = sourcesOver(backend);
  assertExactly(await registerClientAccount(sources, validForm()), SUBMITTED);
  const [accountId] = backend.accounts.keys();
  backend.calls.length = 0;
  return { backend, accountId };
}

// Request-scoped confirmation stand-in: a deliberate verification reports
// the account it verified, the fresh user read reports it confirmed, and the
// stored session belongs to it, unless overridden.
function confirmationProvider(accountId, overrides = {}) {
  const calls = [];
  const user = {
    kind: "user",
    id: accountId,
    emailConfirmedAt: CONFIRMED_AT,
  };
  const provider = {
    verifyEmailToken: async (...args) => {
      calls.push(["verifyEmailToken", ...args]);
      return {
        kind: "verified",
        userId: accountId,
        sessionUserId: accountId,
        readUser: async () => {
          calls.push(["readUser"]);
          return overrides.readUser ?? user;
        },
        ...overrides.verification,
      };
    },
    currentUser: async () => {
      calls.push(["currentUser"]);
      return overrides.currentUser ?? user;
    },
    session: {
      currentSubject: async () => {
        calls.push(["session"]);
        if (overrides.stored instanceof Error) {
          throw overrides.stored;
        }
        return Object.hasOwn(overrides, "stored")
          ? overrides.stored
          : accountId;
      },
    },
    ...overrides.provider,
  };
  return { calls, provider };
}

function confirmationSources(backend, provider) {
  return {
    provider: async () => provider,
    provisioning: async () => backend.provisioning,
  };
}

// ---------------------------------------------------------------------------
// 1. Amended D-01 and the Option A signup boundary
// ---------------------------------------------------------------------------

test("1. a valid registration creates one unconfirmed account, its pending pair, and one confirmation request, in that order", async () => {
  const backend = syntheticBackend();
  const { sources, gate } = sourcesOver(backend);
  const state = await registerClientAccount(sources, validForm());
  assertExactly(state, SUBMITTED);
  assertNothingLeaks(state);
  const [accountId] = backend.accounts.keys();
  const [user] = backend.users;
  const [profile] = backend.profiles;
  // DEV-001: account creation also carries the registration path hint (the
  // default client path here), and the pending User insert the display name
  // the form's first and last names make.
  assert.deepEqual(backend.calls, [
    ["createAccount", { email: EMAIL, password: PHRASE }, "client"],
    ["readAccount", accountId],
    ["usersOf", accountId],
    // DEV-001 release 5 (20261210050000): with the first and last names
    // kept apart beside the joined display name.
    [
      "insertPendingUser",
      accountId,
      DISPLAY_NAME,
      { firstName: FIRST_NAME, lastName: LAST_NAME },
    ],
    ["usersOf", accountId],
    ["insertClientProfile", user.id],
    ["clientProfilesOf", user.id],
    ["usersOf", accountId],
    ["requestSignupConfirmation", EMAIL],
  ]);
  // Only the original email and password reach Admin creation: no Confirm
  // Password, role, metadata, identifier, or confirmation override.
  const [, credentials] = backend.calls[0];
  assert.deepEqual(Object.keys(credentials), ["email", "password"]);
  assert.ok(Object.isFrozen(credentials));
  // The gate saw only the address, before anything else ran.
  assert.deepEqual(gate.asked, [[{ email: EMAIL }]]);
  // The pair is pending and unconfirmed: nothing is activated before email
  // verification, and no display name is invented (DEV-001: the display name
  // is exactly the one the form's names make).
  assert.deepEqual(user, {
    id: user.id,
    auth_user_id: accountId,
    account_state: "pending_verification",
  });
  assert.equal(backend.displayNames.get(user.id), DISPLAY_NAME);
  assert.deepEqual(profile, { id: profile.id, user_id: user.id });
  assert.equal(backend.accounts.get(accountId).emailConfirmedAt, undefined);
  assertExactly(INITIAL_REGISTRATION_STATE, { status: "idle" });
});

test("2. only email, password, and confirm_password are read; caller-supplied identity, role, or destination is ignored", async () => {
  const backend = syntheticBackend();
  const { sources } = sourcesOver(backend);
  const foreign = [
    ["auth_user_id", uuid(99)],
    ["user_id", uuid(98)],
    ["client_profile_id", uuid(97)],
    ["role", "staff"],
    ["context", "attorney"],
    ["metadata", '{"role":"staff"}'],
    ["email_confirm", "true"],
    ["confirmed", "true"],
    ["jurisdiction", "synthetic"],
    ["redirect_to", "https://elsewhere.synthetic.invalid/"],
    ["next", "/elsewhere"],
    ["$ACTION_ID_synthetic", ""],
  ];
  assertExactly(
    await registerClientAccount(sources, validForm(foreign)),
    SUBMITTED,
  );
  // DEV-001: no foreign field (a role, a context of "attorney", metadata)
  // moves the registration path hint off the default client path.
  assert.deepEqual(backend.calls[0], [
    "createAccount",
    { email: EMAIL, password: PHRASE },
    "client",
  ]);
  assert.equal(backend.users.length, 1);
  assert.equal(backend.users[0].auth_user_id, [...backend.accounts.keys()][0]);
  assert.equal(backend.users[0].account_state, "pending_verification");
  // Outer whitespace leaves the email only; nothing else about it changes.
  // Both passwords are kept exactly, spaces and composition included.
  const spaced = "  Synthetic phrase, kept as is  ";
  for (const [email, expected] of [
    [`  \t${EMAIL}\n `, EMAIL],
    ["Applicant.Case@Synthetic.Invalid", "Applicant.Case@Synthetic.Invalid"],
  ]) {
    const validation = validateRegistration(
      form([
        ["email", email],
        ["password", spaced],
        ["confirm_password", spaced],
      ]),
    );
    assert.equal(validation.ok, true);
    assert.deepEqual(validation.value, { email: expected, password: spaced });
  }
  const composed = "Caf\u00E9 synthetic phrase";
  const decomposed = "Cafe\u0301 synthetic phrase";
  // Canonically equivalent spellings stay distinct: nothing is normalized.
  assert.notEqual(composed, decomposed);
  for (const phrase of [composed, decomposed]) {
    const kept = validateRegistration(formFor(phrase)).value;
    assert.deepEqual(Object.keys(kept), ["email", "password"]);
    assert.equal(kept.password, phrase);
  }
});

test("3. missing, repeated, or non-text fields are refused before the gate or any provider is asked", async () => {
  const cases = [
    [form([]), ["email", "password", "confirm_password"]],
    [form([["email", "   "]]), ["email", "password", "confirm_password"]],
    [
      form([
        ["email", "not-an-address"],
        ["password", PHRASE],
        ["confirm_password", PHRASE],
      ]),
      ["email"],
    ],
    [
      form([
        ["email", `${"a".repeat(250)}@x.invalid`],
        ["password", PHRASE],
        ["confirm_password", PHRASE],
      ]),
      ["email"],
    ],
    [
      form([
        ["email", EMAIL],
        ["email", "second@synthetic.invalid"],
        ["password", PHRASE],
        ["confirm_password", PHRASE],
      ]),
      ["email"],
    ],
    [
      form([
        ["email", EMAIL],
        ["password", PHRASE],
        ["password", PHRASE],
        ["confirm_password", PHRASE],
      ]),
      ["password", "confirm_password"],
    ],
    [
      form([
        ["email", EMAIL],
        ["password", new Blob([PHRASE])],
        ["confirm_password", PHRASE],
      ]),
      ["password", "confirm_password"],
    ],
    [
      form([
        ["email", EMAIL],
        ["password", PHRASE],
      ]),
      ["confirm_password"],
    ],
    [undefined, ["email", "password", "confirm_password"]],
    [
      { email: EMAIL, password: PHRASE, confirm_password: PHRASE },
      ["email", "password", "confirm_password"],
    ],
  ];
  for (const [payload, fields] of cases) {
    const backend = syntheticBackend();
    const { sources, gate, built } = sourcesOver(backend);
    const state = await registerClientAccount(sources, payload);
    assert.equal(state.status, "invalid");
    // DEV-001: none of these payloads carries the sign-up form's own fields,
    // so their messages follow the credentials' ones, in the form's order.
    assert.deepEqual(Object.keys(state.fieldErrors), [
      ...fields,
      "first_name",
      "last_name",
      "agreement",
    ]);
    assertFrozenData(state);
    assertNothingLeaks(state);
    assert.deepEqual(backend.calls, []);
    assert.deepEqual(gate.asked, []);
    assert.deepEqual(built, { provisioning: 0, dispatch: 0 });
  }
  assert.deepEqual(validateRegistration(form([])).fieldErrors, {
    email: ["Enter your email address."],
    password: ["Enter a password."],
    confirm_password: ["Confirm your password."],
  });
});

test("4. Confirm Password must equal the password exactly, before any Admin creation, and is never sent on", async () => {
  for (const [phrase, confirmation] of [
    [PHRASE, `${PHRASE} `],
    [PHRASE, PHRASE.toUpperCase()],
    ["Caf\u00E9 synthetic phrase", "Cafe\u0301 synthetic phrase"],
    [PHRASE, ""],
  ]) {
    const backend = syntheticBackend();
    const { sources, gate } = sourcesOver(backend);
    const state = await registerClientAccount(
      sources,
      formFor(phrase, confirmation),
    );
    assert.equal(state.status, "invalid");
    assert.deepEqual(state.fieldErrors, {
      confirm_password: [
        confirmation === ""
          ? "Confirm your password."
          : "The passwords don't match.",
      ],
    });
    assert.deepEqual(backend.calls, []);
    assert.deepEqual(gate.asked, []);
  }
  const accepted = validateRegistration(validForm());
  assert.deepEqual(Object.keys(accepted.value), ["email", "password"]);
});

test("5. the minimum is 15 Unicode code points, not UTF-16 units, graphemes, or bytes, with no truncation or normalization", () => {
  const supplementary = "\u{1D49C}"; // a mathematical letter: two UTF-16 units
  const cases = [
    ["a".repeat(14), false],
    ["a".repeat(15), true],
    ["\u00E9".repeat(14), false],
    ["\u00E9".repeat(15), true],
    ["\u4E2D".repeat(14), false],
    ["\u4E2D".repeat(15), true],
    [supplementary.repeat(14), false],
    [supplementary.repeat(15), true],
    // Seven graphemes of two code points each is still 14 code points.
    ["e\u0301".repeat(7), false],
    ["e\u0301".repeat(7) + "x", true],
    [" ".repeat(15), true],
  ];
  for (const [phrase, valid] of cases) {
    const validation = validateRegistration(formFor(phrase));
    assert.equal(validation.ok, valid, JSON.stringify(phrase));
    if (valid) {
      assert.equal(validation.value.password, phrase);
    } else {
      assert.deepEqual(validation.fieldErrors, {
        password: ["Use at least 15 characters."],
      });
    }
  }
  // 14 supplementary code points are 28 UTF-16 units and 56 bytes, and still
  // too short.
  assert.equal(supplementary.repeat(14).length, 28);
  // No application maximum: P2-005 sign-in's 1,024-character cap is not
  // copied, and a long passphrase is kept whole.
  const long = "synthetic long phrase ".repeat(100);
  assert.equal(long.length, 2200);
  assert.equal(validateRegistration(formFor(long)).value.password, long);
});

// Form data whose fields hold exactly the given strings. The platform's own
// FormData stores only well-formed text (it replaces an unpaired surrogate),
// so a direct caller is modelled by overriding what it reports.
class RawForm extends FormData {
  #fields;
  constructor(fields) {
    super();
    this.#fields = fields;
  }
  getAll(name) {
    return Object.hasOwn(this.#fields, name) ? [this.#fields[name]] : [];
  }
}

test("6. ill-formed Unicode, such as an unpaired surrogate, is refused rather than replaced", async () => {
  for (const phrase of [
    "synthetic phrase \uD800 7f",
    "synthetic phrase \uDC00 7f",
    "\uD83D" + "synthetic phrase 7f",
  ]) {
    assert.equal(phrase.isWellFormed(), false);
    const payload = new RawForm({
      email: EMAIL,
      password: phrase,
      confirm_password: phrase,
    });
    assert.deepEqual(validateRegistration(payload).fieldErrors, {
      password: ["Enter a valid password."],
    });
    const backend = syntheticBackend();
    const { sources, gate } = sourcesOver(backend);
    assert.equal(
      (await registerClientAccount(sources, payload)).status,
      "invalid",
    );
    assert.deepEqual(backend.calls, []);
    assert.deepEqual(gate.asked, []);
  }
  assert.deepEqual(
    validateRegistration(
      new RawForm({
        email: "applicant\uD800@synthetic.invalid",
        password: PHRASE,
        confirm_password: PHRASE,
      }),
    ).fieldErrors,
    { email: ["Enter a valid email address."] },
  );
  // Through the platform's FormData, an unpaired surrogate never arrives as
  // such: it is already U+FFFD, an ordinary character, before any check.
  const transported = form([["password", "synthetic phrase \uD800 7f"]]).get(
    "password",
  );
  assert.equal(transported, "synthetic phrase \uFFFD 7f");
});

test("7. emojis and emoji sequences are refused; digits, '#', '*', symbols, and international text are not", () => {
  // The rule uses the runtime's Unicode property data; it is tested on
  // Unicode 16.0 and must not run on older data.
  assert.ok(
    Number.parseFloat(process.versions.unicode) >= 16,
    process.versions.unicode,
  );
  const pad = "synthetic phrase ";
  const emoji = {
    "single emoji": "\u{1F600}",
    "emoji with VS16": "\u2764\uFE0F",
    "text symbol with VS16": "\u00A9\uFE0F",
    "digit with VS16": "7\uFE0F",
    "'#' with VS16": "#\uFE0F",
    "default emoji with VS15": "\u231A\uFE0E",
    "regional-indicator flag": "\u{1F1FA}\u{1F1F8}",
    "single regional indicator": "\u{1F1E6}",
    "non-RGI regional-indicator pair": "\u{1F1E6}\u{1F1E6}",
    "keycap digit": "1\uFE0F\u20E3",
    "keycap '#'": "#\uFE0F\u20E3",
    "keycap '*'": "*\uFE0F\u20E3",
    "non-RGI keycap without VS16": "1\u20E3",
    "skin-tone sequence": "\u{1F44B}\u{1F3FD}",
    "skin-tone modifier alone": "\u{1F3FD}",
    "skin-tone on a text-default base": "\u261D\u{1F3FB}",
    "ZWJ sequence": "\u{1F468}\u200D\u{1F4BB}",
    "non-RGI ZWJ sequence": "\u{1F468}\u200D\u{1F98B}\u200D\u{1F680}",
    "joined text-default pictographs": "\u2620\u200D\u2620",
    "tag-sequence flag":
      "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}",
    "non-RGI tag sequence": "\u{1F3F4}\u{E0078}\u{E0079}\u{E007F}",
    "stray tag character": "\u{E0061}",
  };
  for (const [name, sample] of Object.entries(emoji)) {
    for (const phrase of [
      sample + pad,
      pad + sample,
      `${pad}${sample}${pad}`,
    ]) {
      assert.deepEqual(
        validateRegistration(formFor(phrase)).fieldErrors,
        { password: ["Emojis aren't allowed."] },
        name,
      );
    }
  }
  // A code point this runtime reserves for future emoji is refused too.
  const reserved = new RegExp("[\\p{Extended_Pictographic}&&\\p{Cn}]", "v");
  let future = null;
  for (let point = 0x1fa00; point <= 0x1faff && future === null; point += 1) {
    if (reserved.test(String.fromCodePoint(point))) {
      future = String.fromCodePoint(point);
    }
  }
  assert.ok(future !== null);
  assert.equal(validateRegistration(formFor(pad + future)).ok, false);
  // Negative controls: no broad emoji filter applies.
  const allowed = {
    "ASCII digits": "0123456789 synthetic",
    "'#' and '*'": "#*#* synthetic phrase",
    "punctuation and text symbols":
      "synthetic, phrase! (7f3a) \u00A9 \u00AE \u2122 \u2190 \u2194",
    "text-default symbols without VS16":
      "synthetic \u263A \u2665 \u2714 \u2708 phrase",
    "text-default symbol with VS15": "synthetic \u263A\uFE0E phrase 7f",
    spaces: "synthetic   spaced   phrase",
    "accented letters": "\u00E9t\u00E9 synth\u00E9tique fran\u00E7ais",
    "non-Latin scripts":
      "\u0441\u0438\u043D\u0442\u0435\u0442\u0438\u043A\u0430 \u4E2D\u6587 \u0639\u0631\u0628\u064A",
    "joiner inside a script": "\u0915\u094D\u200D\u0937 synthetic phrase",
    passphrase: "a synthetic passphrase of plain words",
  };
  for (const [name, phrase] of Object.entries(allowed)) {
    const validation = validateRegistration(formFor(phrase));
    assert.equal(validation.ok, true, name);
    assert.equal(validation.value.password, phrase, name);
  }
  // Too short and with an emoji: both rules are reported.
  assert.deepEqual(
    validateRegistration(formFor("short\u{1F600}")).fieldErrors,
    {
      password: ["Use at least 15 characters.", "Emojis aren't allowed."],
    },
  );
});

// ---------------------------------------------------------------------------
// 9. Default-deny abuse control and fail-closed configuration
// ---------------------------------------------------------------------------

test("8. a missing, unavailable, throttling, denying, or malformed abuse-control decision creates nothing", async () => {
  for (const decision of [
    "deny",
    "throttle",
    "unavailable",
    "ALLOW",
    "allowed",
    true,
    null,
    undefined,
    { decision: "allow" },
    new Error(DETAIL),
  ]) {
    const backend = syntheticBackend();
    const { sources, built, gate } = sourcesOver(backend, decision);
    assertExactly(
      await registerClientAccount(sources, validForm()),
      UNAVAILABLE,
    );
    assert.equal(gate.asked.length, 1);
    assert.deepEqual(backend.calls, []);
    assert.deepEqual(built, { provisioning: 0, dispatch: 0 });
  }
  // The deployed control is the default-deny one: it never allows, so
  // deployed registration stays refused before any Admin creation, database
  // write, or email request. The only allow is an injected test port.
  assert.equal(
    await NO_TRUSTED_ABUSE_CONTROL.decide({ email: EMAIL }),
    "unavailable",
  );
  assert.ok(Object.isFrozen(NO_TRUSTED_ABUSE_CONTROL));
  const backend = syntheticBackend();
  assertExactly(
    await registerClientAccount(
      {
        abuseControl: NO_TRUSTED_ABUSE_CONTROL,
        provisioning: async () => backend.provisioning,
        dispatch: async () => backend.dispatch,
      },
      validForm(),
    ),
    UNAVAILABLE,
  );
  assert.deepEqual(backend.calls, []);
  // A missing gate is refused the same way.
  for (const abuse of [undefined, null, {}, { decide: "allow" }]) {
    const other = syntheticBackend();
    assertExactly(
      await registerClientAccount(
        {
          abuseControl: abuse,
          provisioning: async () => other.provisioning,
          dispatch: async () => other.dispatch,
        },
        validForm(),
      ),
      UNAVAILABLE,
    );
    assert.deepEqual(other.calls, []);
  }
});

test("9. an unbound or failing provisioning or dispatch port refuses before any privileged call", async () => {
  const unbound = [
    async () => null,
    async () => undefined,
    async () => "port",
    async () => {
      throw new Error(DETAIL);
    },
  ];
  for (const missing of unbound) {
    for (const which of ["provisioning", "dispatch"]) {
      const backend = syntheticBackend();
      const { sources } = sourcesOver(backend);
      const state = await registerClientAccount(
        { ...sources, [which]: missing },
        validForm(),
      );
      assertExactly(state, UNAVAILABLE);
      assert.deepEqual(backend.calls, []);
    }
  }
});

// ---------------------------------------------------------------------------
// 5 and 6. Duplicates, uncertainty, and the pre-verification failure matrix
// ---------------------------------------------------------------------------

test("10. a refused, duplicate, unknown, or thrown Admin creation stops at once, adopts nothing, and reveals nothing", async () => {
  const outcomes = [
    async () => ({ kind: "rejected" }),
    async () => ({ kind: "unknown" }),
    async () => ({ kind: "created" }),
    async () => ({
      kind: "created",
      account: { id: "not-a-uuid", email: EMAIL },
    }),
    async () => ({
      kind: "created",
      account: { id: uuid(5), email: EMAIL, emailConfirmedAt: CONFIRMED_AT },
    }),
    async () => ({
      kind: "created",
      account: { id: uuid(5), email: EMAIL, emailConfirmedAt: undefined },
      role: "staff",
    }),
    async () => null,
    async () => {
      throw new Error(DETAIL);
    },
  ];
  for (const createAccount of outcomes) {
    const backend = syntheticBackend();
    backend.provisioning.createAccount = async (...args) => {
      backend.calls.push(["createAccount", ...args]);
      return createAccount();
    };
    const { sources } = sourcesOver(backend);
    const state = await registerClientAccount(sources, validForm());
    assertExactly(state, SUBMITTED);
    assertNothingLeaks(state);
    assert.deepEqual(backend.names(), ["createAccount"]);
  }
  // A second anonymous signup for a registered address is refused by the
  // provider and answered exactly like the first: no lookup by email, no
  // update, no second User or profile, and no email.
  const backend = syntheticBackend();
  const { sources } = sourcesOver(backend);
  const first = await registerClientAccount(sources, validForm());
  backend.calls.length = 0;
  const second = await registerClientAccount(
    sources,
    form([
      ["email", EMAIL.toUpperCase()],
      ["password", "another synthetic phrase"],
      ["confirm_password", "another synthetic phrase"],
      // DEV-001: the sign-up form's required fields.
      ...DETAILS,
    ]),
  );
  assert.equal(second, first);
  assert.deepEqual(backend.names(), ["createAccount"]);
  assert.equal(backend.accounts.size, 1);
  assert.equal(backend.users.length, 1);
  assert.equal(backend.profiles.length, 1);
});

test("11. an Admin reread that does not match the created, unconfirmed account stops before any database write", async () => {
  const rereads = [
    () => ({ kind: "unreadable" }),
    (account) => ({ kind: "account", account: { ...account, id: uuid(77) } }),
    (account) => ({
      kind: "account",
      account: { ...account, email: "other@synthetic.invalid" },
    }),
    (account) => ({
      kind: "account",
      account: { ...account, emailConfirmedAt: CONFIRMED_AT },
    }),
    (account) => ({
      kind: "account",
      account: { ...account, emailConfirmedAt: 0 },
    }),
    (account) => ({ kind: "account", account, extra: true }),
    () => {
      throw new Error(DETAIL);
    },
  ];
  for (const reread of rereads) {
    const backend = syntheticBackend();
    backend.provisioning.readAccount = async (accountId) => {
      backend.calls.push(["readAccount", accountId]);
      return reread({ ...backend.accounts.get(accountId) });
    };
    const { sources } = sourcesOver(backend);
    assertExactly(await registerClientAccount(sources, validForm()), SUBMITTED);
    assert.deepEqual(backend.names(), ["createAccount", "readAccount"]);
    assert.deepEqual(backend.users, []);
  }
  // A provider record for a different address than submitted is a mismatch,
  // even when both reads agree with each other.
  const backend = syntheticBackend();
  const create = backend.provisioning.createAccount;
  backend.provisioning.createAccount = async (credentials) => {
    const created = await create({
      ...credentials,
      email: "other@synthetic.invalid",
    });
    backend.calls.at(-1).splice(1, 1, credentials);
    return created;
  };
  const { sources } = sourcesOver(backend);
  assertExactly(await registerClientAccount(sources, validForm()), SUBMITTED);
  assert.deepEqual(backend.names(), ["createAccount", "readAccount"]);
  assert.deepEqual(backend.users, []);
});

test("12. a User already linked to the new account is a conflict and is never claimed", async () => {
  for (const existing of [
    (accountId) => ({
      kind: "rows",
      rows: [
        { id: uuid(1500), auth_user_id: accountId, account_state: "active" },
      ],
    }),
    (accountId) => ({
      kind: "rows",
      rows: [
        {
          id: uuid(1500),
          auth_user_id: accountId,
          account_state: "pending_verification",
        },
      ],
    }),
    () => ({ kind: "unreadable" }),
    () => ({ kind: "rows" }),
    () => {
      throw new Error(DETAIL);
    },
  ]) {
    const backend = syntheticBackend();
    backend.provisioning.usersOf = async (accountId) => {
      backend.calls.push(["usersOf", accountId]);
      return existing(accountId);
    };
    const { sources } = sourcesOver(backend);
    assertExactly(await registerClientAccount(sources, validForm()), SUBMITTED);
    assert.deepEqual(backend.names(), [
      "createAccount",
      "readAccount",
      "usersOf",
    ]);
    assert.deepEqual(writesIn(backend), ["createAccount"]);
  }
});

test("13. a failed or unproven User insert stops: no profile, no email, no repair", async () => {
  const inserts = [
    () => ({ kind: "unreadable" }),
    () => ({ kind: "rows", rows: [] }),
    (accountId) => ({
      kind: "rows",
      rows: [
        { id: uuid(1500), auth_user_id: accountId, account_state: "active" },
      ],
    }),
    () => ({
      kind: "rows",
      rows: [
        {
          id: uuid(1500),
          auth_user_id: uuid(4040),
          account_state: "pending_verification",
        },
      ],
    }),
    (accountId) => ({
      kind: "rows",
      rows: [
        {
          id: uuid(1500),
          auth_user_id: accountId,
          account_state: "pending_verification",
        },
        {
          id: uuid(1501),
          auth_user_id: accountId,
          account_state: "pending_verification",
        },
      ],
    }),
    (accountId) => ({
      kind: "rows",
      rows: [
        {
          id: uuid(1500),
          auth_user_id: accountId,
          account_state: "pending_verification",
          display_name: "x",
        },
      ],
    }),
    () => {
      throw new Error(DETAIL);
    },
  ];
  for (const insert of inserts) {
    const backend = syntheticBackend();
    backend.provisioning.insertPendingUser = async (accountId, ...rest) => {
      backend.calls.push(["insertPendingUser", accountId, ...rest]);
      return insert(accountId);
    };
    const { sources } = sourcesOver(backend);
    assertExactly(await registerClientAccount(sources, validForm()), SUBMITTED);
    assert.deepEqual(backend.names(), [
      "createAccount",
      "readAccount",
      "usersOf",
      "insertPendingUser",
    ]);
  }
  // An insert whose reread does not show that same pending User also stops.
  const backend = syntheticBackend();
  const usersOf = backend.provisioning.usersOf;
  let reads = 0;
  backend.provisioning.usersOf = async (accountId) => {
    reads += 1;
    const result = await usersOf(accountId);
    return reads === 2 ? { kind: "rows", rows: [] } : result;
  };
  const { sources } = sourcesOver(backend);
  assertExactly(await registerClientAccount(sources, validForm()), SUBMITTED);
  assert.deepEqual(backend.profiles, []);
  assert.ok(!backend.names().includes("requestSignupConfirmation"));
});

test("14. a failed Client-profile write leaves the User pending, sends no email, and is never reconstructed", async () => {
  for (const failure of [
    { insertClientProfile: async () => ({ kind: "unreadable" }) },
    { insertClientProfile: async () => ({ kind: "rows", rows: [] }) },
    {
      insertClientProfile: async () => ({
        kind: "rows",
        rows: [{ id: uuid(2500), user_id: uuid(1) }],
      }),
    },
    {
      insertClientProfile: async () => {
        throw new Error(DETAIL);
      },
    },
    { clientProfilesOf: async () => ({ kind: "rows", rows: [] }) },
    { clientProfilesOf: async () => ({ kind: "unreadable" }) },
  ]) {
    const backend = syntheticBackend();
    Object.assign(backend.provisioning, failure);
    const { sources } = sourcesOver(backend);
    assertExactly(await registerClientAccount(sources, validForm()), SUBMITTED);
    assert.equal(backend.users.length, 1);
    assert.equal(backend.users[0].account_state, "pending_verification");
    assert.ok(!backend.names().includes("requestSignupConfirmation"));
    assert.ok(!backend.names().includes("activatePendingUser"));
    // The pending orphan cannot be completed by confirmation or resume.
    const [accountId] = backend.accounts.keys();
    backend.calls.length = 0;
    backend.provisioning.clientProfilesOf = async (userId) => {
      backend.calls.push(["clientProfilesOf", userId]);
      return { kind: "rows", rows: [] };
    };
    const { provider } = confirmationProvider(accountId);
    assert.equal(
      await confirmRegistrationEmail(
        confirmationSources(backend, provider),
        LINK_HASH,
      ),
      "failed",
    );
    assert.equal(
      await resumeRegistration(confirmationSources(backend, provider)),
      "failed",
    );
    assert.deepEqual(writesIn(backend), []);
    assert.equal(backend.users[0].account_state, "pending_verification");
  }
  // A User that stopped being pending before the email request is also
  // left alone.
  const backend = syntheticBackend();
  const usersOf = backend.provisioning.usersOf;
  let reads = 0;
  backend.provisioning.usersOf = async (accountId) => {
    reads += 1;
    const result = await usersOf(accountId);
    return reads === 3
      ? {
          kind: "rows",
          rows: result.rows.map((row) => ({
            ...row,
            account_state: "suspended",
          })),
        }
      : result;
  };
  const { sources } = sourcesOver(backend);
  assertExactly(await registerClientAccount(sources, validForm()), SUBMITTED);
  assert.ok(!backend.names().includes("requestSignupConfirmation"));
});

test("15. exactly one confirmation email is requested, for the provider's address, and a failed or unknown dispatch is never retried", async () => {
  for (const dispatchResult of [
    async () => false,
    async () => {
      throw new Error(DETAIL);
    },
    async () => "accepted",
  ]) {
    const backend = syntheticBackend();
    backend.dispatch.requestSignupConfirmation = async (...args) => {
      backend.calls.push(["requestSignupConfirmation", ...args]);
      return dispatchResult();
    };
    const { sources } = sourcesOver(backend);
    const state = await registerClientAccount(
      sources,
      form([
        ["email", "Applicant@Synthetic.Invalid"],
        ["password", PHRASE],
        ["confirm_password", PHRASE],
        // DEV-001: the sign-up form's required fields.
        ...DETAILS,
      ]),
    );
    assertExactly(state, SUBMITTED);
    assert.deepEqual(
      backend.calls.filter((call) => call[0] === "requestSignupConfirmation"),
      [["requestSignupConfirmation", "applicant@synthetic.invalid"]],
    );
    // The pair stays pending; nothing about delivery is claimed.
    assert.equal(backend.users[0].account_state, "pending_verification");
  }
});

test("16. the provider's actual password maximum applies, counted in its own unit, and nothing is truncated", async () => {
  // A synthetic provider with a UTF-8 byte maximum; the application has no
  // cap of its own and claims no deployed maximum.
  for (const maxPasswordBytes of [72, 100]) {
    const ascii = (count) => "s".repeat(count);
    const threeByte = (count) => "\u4E2D".repeat(count);
    for (const [phrase, fits] of [
      [ascii(maxPasswordBytes), true],
      [ascii(maxPasswordBytes + 1), false],
      [threeByte(Math.floor(maxPasswordBytes / 3)), true],
      [threeByte(Math.floor(maxPasswordBytes / 3) + 1), false],
    ]) {
      const backend = syntheticBackend({ maxPasswordBytes });
      const { sources } = sourcesOver(backend);
      assertExactly(
        await registerClientAccount(sources, formFor(phrase)),
        SUBMITTED,
      );
      // DEV-001: with the registration path hint (the default client path).
      assert.deepEqual(backend.calls[0], [
        "createAccount",
        { email: EMAIL, password: phrase },
        "client",
      ]);
      assert.equal(backend.accounts.size, fits ? 1 : 0);
      assert.equal(backend.names().includes("requestSignupConfirmation"), fits);
    }
  }
});

// ---------------------------------------------------------------------------
// 3, 4, 6, and 7. Confirmation and token-free resume
// ---------------------------------------------------------------------------

test("17. a deliberate verification of the right account activates its complete pending pair, conditionally, and confirms", async () => {
  const { backend, accountId } = await registered();
  const [user] = backend.users;
  const [profile] = backend.profiles;
  const { calls, provider } = confirmationProvider(accountId);
  const result = await confirmRegistrationEmail(
    confirmationSources(backend, provider),
    LINK_HASH,
  );
  assert.equal(result, "confirmed");
  assert.deepEqual(calls, [
    ["verifyEmailToken", LINK_HASH],
    ["readUser"],
    ["session"],
  ]);
  assert.deepEqual(backend.calls, [
    ["usersOf", accountId],
    ["clientProfilesOf", user.id],
    ["activatePendingUser", user.id, accountId],
    ["usersOf", accountId],
    ["clientProfilesOf", user.id],
  ]);
  assert.equal(user.account_state, "active");
  assert.equal(backend.profiles.length, 1);
  assert.equal(backend.profiles[0], profile);
  // A repeated confirmation of an already active pair is read-only.
  backend.calls.length = 0;
  assert.equal(
    await confirmRegistrationEmail(
      confirmationSources(backend, provider),
      LINK_HASH,
    ),
    "confirmed",
  );
  assert.deepEqual(writesIn(backend), []);
});

test("18. without both bound ports the token is never verified, so an unconfigured server cannot consume it", async () => {
  const { backend, accountId } = await registered();
  const { calls, provider } = confirmationProvider(accountId);
  for (const sources of [
    {
      provider: async () => null,
      provisioning: async () => backend.provisioning,
    },
    { provider: async () => provider, provisioning: async () => null },
    {
      provider: async () => {
        throw new Error(DETAIL);
      },
      provisioning: async () => backend.provisioning,
    },
  ]) {
    assert.equal(await confirmRegistrationEmail(sources, LINK_HASH), "failed");
    assert.equal(await resumeRegistration(sources), "failed");
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(backend.calls, []);
});

test("19. invalid, expired, replayed, raced, or malformed verification, and mismatched or unconfirmed evidence, fail closed with no write", async () => {
  const { backend, accountId } = await registered();
  const other = uuid(4040);
  const cases = [
    { verifyEmailToken: async () => ({ kind: "rejected" }) },
    {
      verifyEmailToken: async () => {
        throw new Error(DETAIL);
      },
    },
    { verifyEmailToken: async () => null },
    { verifyEmailToken: async () => ({ kind: "verified" }) },
    { verification: { userId: "", sessionUserId: "" } },
    { verification: { sessionUserId: other } },
    { verification: { userId: other } },
    { verification: { sessionUserId: undefined } },
    { verification: { readUser: "not a function" } },
    { verification: { extra: true } },
    { readUser: { kind: "unreadable" } },
    { readUser: { kind: "user", id: other, emailConfirmedAt: CONFIRMED_AT } },
    { readUser: { kind: "user", id: accountId, emailConfirmedAt: null } },
    { readUser: { kind: "user", id: accountId, emailConfirmedAt: "" } },
    { readUser: { kind: "user", id: accountId } },
    {
      readUser: {
        kind: "user",
        id: accountId,
        emailConfirmedAt: CONFIRMED_AT,
        role: "staff",
      },
    },
  ];
  for (const overrides of cases) {
    const { verifyEmailToken, ...rest } = overrides;
    const stand = confirmationProvider(accountId, rest);
    if (verifyEmailToken !== undefined) {
      stand.provider.verifyEmailToken = async (...args) => {
        stand.calls.push(["verifyEmailToken", ...args]);
        return verifyEmailToken();
      };
    }
    backend.calls.length = 0;
    const result = await confirmRegistrationEmail(
      confirmationSources(backend, stand.provider),
      LINK_HASH,
    );
    assert.equal(result, "failed", JSON.stringify(overrides));
    // One verification per attempt, and no privileged read or write.
    assert.equal(
      stand.calls.filter((call) => call[0] === "verifyEmailToken").length,
      1,
    );
    assert.deepEqual(backend.calls, []);
    assert.equal(backend.users[0].account_state, "pending_verification");
  }
});

test("20. a missing, repeated, or mismatched User or profile is denied and never created or reconstructed", async () => {
  const pending = (accountId) => ({
    kind: "rows",
    rows: [
      {
        id: uuid(1500),
        auth_user_id: accountId,
        account_state: "pending_verification",
      },
    ],
  });
  const cases = [
    { usersOf: async () => ({ kind: "rows", rows: [] }) },
    { usersOf: async () => ({ kind: "unreadable" }) },
    {
      usersOf: async (accountId) => ({
        kind: "rows",
        rows: [
          ...pending(accountId).rows,
          {
            id: uuid(1501),
            auth_user_id: accountId,
            account_state: "pending_verification",
          },
        ],
      }),
    },
    {
      usersOf: async () => ({
        kind: "rows",
        rows: [
          {
            id: uuid(1500),
            auth_user_id: uuid(1),
            account_state: "pending_verification",
          },
        ],
      }),
    },
    {
      usersOf: pending,
      clientProfilesOf: async () => ({ kind: "rows", rows: [] }),
    },
    {
      usersOf: pending,
      clientProfilesOf: async () => ({
        kind: "rows",
        rows: [{ id: uuid(2500), user_id: uuid(1499) }],
      }),
    },
    {
      usersOf: pending,
      clientProfilesOf: async (userId) => ({
        kind: "rows",
        rows: [
          { id: uuid(2500), user_id: userId },
          { id: uuid(2501), user_id: userId },
        ],
      }),
    },
  ];
  for (const overrides of cases) {
    const backend = syntheticBackend();
    const accountId = uuid(1);
    Object.assign(backend.provisioning, overrides);
    for (const run of [
      (sources) => confirmRegistrationEmail(sources, LINK_HASH),
      (sources) => resumeRegistration(sources),
    ]) {
      const { provider } = confirmationProvider(accountId);
      assert.equal(await run(confirmationSources(backend, provider)), "failed");
    }
    assert.deepEqual(writesIn(backend), []);
  }
});

test("21. suspended, closed, or unknown states are never activated, and a concurrent suspension always wins", async () => {
  for (const state of ["suspended", "closed", "deleted", "", null, undefined]) {
    const { backend, accountId } = await registered();
    backend.users[0].account_state = state;
    const { provider } = confirmationProvider(accountId);
    assert.equal(
      await confirmRegistrationEmail(
        confirmationSources(backend, provider),
        LINK_HASH,
      ),
      "failed",
    );
    assert.equal(
      await resumeRegistration(confirmationSources(backend, provider)),
      "failed",
    );
    assert.deepEqual(writesIn(backend), []);
    assert.equal(backend.users[0].account_state, state);
  }
  // The conditional update loses to a suspension that lands between the read
  // and the write: zero rows change, and the reread denies.
  const { backend, accountId } = await registered();
  backend.provisioning.activatePendingUser = async (userId, account) => {
    backend.calls.push(["activatePendingUser", userId, account]);
    backend.users[0].account_state = "suspended";
    return { kind: "rows", rows: [] };
  };
  const { provider } = confirmationProvider(accountId);
  assert.equal(
    await confirmRegistrationEmail(
      confirmationSources(backend, provider),
      LINK_HASH,
    ),
    "failed",
  );
  assert.equal(backend.users[0].account_state, "suspended");
});

test("22. activation is decided by a fresh read, never by the write's own answer", async () => {
  // Zero rows because a concurrent confirmation already activated the exact
  // pair: the fresh read shows it complete and active, so it is idempotent.
  {
    const { backend, accountId } = await registered();
    backend.provisioning.activatePendingUser = async (userId, account) => {
      backend.calls.push(["activatePendingUser", userId, account]);
      backend.users[0].account_state = "active";
      return { kind: "rows", rows: [] };
    };
    const { provider } = confirmationProvider(accountId);
    assert.equal(
      await confirmRegistrationEmail(
        confirmationSources(backend, provider),
        LINK_HASH,
      ),
      "confirmed",
    );
  }
  // A failed, unknown, malformed, or contradictory write answer denies, even
  // if the write may have landed; a later resume can confirm it.
  for (const answer of [
    async () => ({ kind: "unreadable" }),
    async () => {
      throw new Error(DETAIL);
    },
    async (userId, account) => ({
      kind: "rows",
      rows: [
        {
          id: userId,
          auth_user_id: account,
          account_state: "pending_verification",
        },
      ],
    }),
    async (userId) => ({
      kind: "rows",
      rows: [{ id: userId, auth_user_id: uuid(1), account_state: "active" }],
    }),
    async (userId, account) => ({
      kind: "rows",
      rows: [
        { id: userId, auth_user_id: account, account_state: "active" },
        { id: uuid(1501), auth_user_id: account, account_state: "active" },
      ],
    }),
  ]) {
    const { backend, accountId } = await registered();
    backend.provisioning.activatePendingUser = async (...args) => {
      backend.calls.push(["activatePendingUser", ...args]);
      return answer(...args);
    };
    const { provider } = confirmationProvider(accountId);
    assert.equal(
      await confirmRegistrationEmail(
        confirmationSources(backend, provider),
        LINK_HASH,
      ),
      "failed",
    );
  }
  // A write that reports success but whose fresh read is not active denies.
  const { backend, accountId } = await registered();
  backend.provisioning.activatePendingUser = async (userId, account) => {
    backend.calls.push(["activatePendingUser", userId, account]);
    return {
      kind: "rows",
      rows: [{ id: userId, auth_user_id: account, account_state: "active" }],
    };
  };
  const { provider } = confirmationProvider(accountId);
  assert.equal(
    await confirmRegistrationEmail(
      confirmationSources(backend, provider),
      LINK_HASH,
    ),
    "failed",
  );
  assert.equal(backend.users[0].account_state, "pending_verification");
});

test("23. an active account whose session cannot be shown stored is told to sign in, never confirmed", async () => {
  for (const stored of [null, uuid(4040), "", new Error(DETAIL), 42]) {
    const { backend, accountId } = await registered();
    const { provider } = confirmationProvider(accountId, { stored });
    assert.equal(
      await confirmRegistrationEmail(
        confirmationSources(backend, provider),
        LINK_HASH,
      ),
      "sign-in-needed",
    );
    assert.equal(backend.users[0].account_state, "active");
  }
});

test("24. token-free resume needs a fresh, confirmed session of the same account and its complete pair, and never creates one", async () => {
  // Signed out: sign in first, and nothing privileged is touched.
  {
    const { backend, accountId } = await registered();
    const { calls, provider } = confirmationProvider(accountId, {
      stored: null,
    });
    assert.equal(
      await resumeRegistration(confirmationSources(backend, provider)),
      "sign-in-needed",
    );
    assert.deepEqual(calls, [["session"]]);
    assert.deepEqual(backend.calls, []);
  }
  // A failed session read, another account, or an unconfirmed email fails.
  for (const overrides of [
    { stored: new Error(DETAIL) },
    { currentUser: { kind: "unreadable" } },
    {
      currentUser: {
        kind: "user",
        id: uuid(4040),
        emailConfirmedAt: CONFIRMED_AT,
      },
    },
    { currentUser: { kind: "user", id: uuid(1), emailConfirmedAt: null } },
  ]) {
    const { backend, accountId } = await registered();
    const { provider } = confirmationProvider(accountId, overrides);
    assert.equal(
      await resumeRegistration(confirmationSources(backend, provider)),
      "failed",
    );
    assert.deepEqual(backend.calls, []);
  }
  // The complete pending pair, after a link that was consumed without
  // activation, is activated by the explicit resume, without any token.
  const { backend, accountId } = await registered();
  const { calls, provider } = confirmationProvider(accountId);
  assert.equal(
    await resumeRegistration(confirmationSources(backend, provider)),
    "confirmed",
  );
  assert.ok(!calls.some((call) => call[0] === "verifyEmailToken"));
  assert.equal(backend.users[0].account_state, "active");
  assert.deepEqual(writesIn(backend), ["activatePendingUser"]);
  // An Auth account with no registration pair (admin-created, invited, or
  // legacy) is never adopted by email or confirmed status.
  const empty = syntheticBackend();
  const stray = confirmationProvider(uuid(9));
  assert.equal(
    await resumeRegistration(confirmationSources(empty, stray.provider)),
    "failed",
  );
  assert.deepEqual(writesIn(empty), []);
  assert.deepEqual(empty.users, []);
  assert.deepEqual(empty.profiles, []);
});

// ---------------------------------------------------------------------------
// 1. Fail-closed project binding and the real installed client
// ---------------------------------------------------------------------------

const PROJECT_REF = "syntheticprojectrefa";
const OTHER_REF = "syntheticprojectrefb";
const PROJECT_URL = `https://${PROJECT_REF}.supabase.co`;
const PUBLISHABLE = "sb_publishable_synthetic7f3a";
const ADMIN = "sb_secret_synthetic7f3a";

const boundEnvironment = (overrides = {}) => ({
  NEXT_PUBLIC_SUPABASE_URL: PROJECT_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE,
  ROSUNO_SUPABASE_ADMIN_KEY: ADMIN,
  ROSUNO_SUPABASE_EXPECTED_PROJECT_REF: PROJECT_REF,
  ...overrides,
});

// A legacy-format project key: three base64url segments whose payload names
// a project and role. Built at run time; it signs nothing.
function legacyKey(claims) {
  const segment = (value) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return [
    segment({ alg: "HS256", typ: "JWT" }),
    segment(claims),
    "c3ludGhldGlj",
  ].join(".");
}

function recordingFactory() {
  const made = [];
  return {
    made,
    create: (...args) => {
      made.push(args);
      return { auth: {}, from: () => ({}) };
    },
  };
}

test("25. a missing, malformed, cross-project, or unsupported binding builds no client and makes no call", async () => {
  const invalid = {
    "missing project ref": { ROSUNO_SUPABASE_EXPECTED_PROJECT_REF: undefined },
    "empty project ref": { ROSUNO_SUPABASE_EXPECTED_PROJECT_REF: "" },
    "malformed project ref": {
      ROSUNO_SUPABASE_EXPECTED_PROJECT_REF: "Synthetic-Ref",
    },
    "cross-project ref": { ROSUNO_SUPABASE_EXPECTED_PROJECT_REF: OTHER_REF },
    "missing URL": { NEXT_PUBLIC_SUPABASE_URL: undefined },
    "HTTP URL": {
      NEXT_PUBLIC_SUPABASE_URL: `http://${PROJECT_REF}.supabase.co`,
    },
    "unexpected host": {
      NEXT_PUBLIC_SUPABASE_URL: `https://${PROJECT_REF}.elsewhere.invalid`,
    },
    "custom domain": {
      NEXT_PUBLIC_SUPABASE_URL: "https://auth.synthetic.invalid",
    },
    "credentials in URL": {
      NEXT_PUBLIC_SUPABASE_URL: `https://user:pw@${PROJECT_REF}.supabase.co`,
    },
    path: { NEXT_PUBLIC_SUPABASE_URL: `${PROJECT_URL}/rest/v1` },
    query: { NEXT_PUBLIC_SUPABASE_URL: `${PROJECT_URL}/?project=${OTHER_REF}` },
    fragment: { NEXT_PUBLIC_SUPABASE_URL: `${PROJECT_URL}/#x` },
    port: { NEXT_PUBLIC_SUPABASE_URL: `${PROJECT_URL}:8443` },
    "upper-case host": {
      NEXT_PUBLIC_SUPABASE_URL: `https://${PROJECT_REF.toUpperCase()}.supabase.co`,
    },
    "padded URL": { NEXT_PUBLIC_SUPABASE_URL: ` ${PROJECT_URL}` },
    "missing publishable key": {
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: undefined,
    },
    "empty publishable key": { NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "" },
    "bare prefix publishable key": {
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_",
    },
    "missing admin key": { ROSUNO_SUPABASE_ADMIN_KEY: undefined },
    "empty admin key": { ROSUNO_SUPABASE_ADMIN_KEY: "" },
    "admin key with whitespace": { ROSUNO_SUPABASE_ADMIN_KEY: `${ADMIN} ` },
    "publishable key as admin key": { ROSUNO_SUPABASE_ADMIN_KEY: PUBLISHABLE },
    "admin key as publishable key": {
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: ADMIN,
    },
    "unsupported admin key shape": {
      ROSUNO_SUPABASE_ADMIN_KEY: "synthetic-admin-7f3a",
    },
    "legacy admin key for another project": {
      ROSUNO_SUPABASE_ADMIN_KEY: legacyKey({
        ref: OTHER_REF,
        role: "service_role",
      }),
    },
    "legacy public key as admin key": {
      ROSUNO_SUPABASE_ADMIN_KEY: legacyKey({ ref: PROJECT_REF, role: "anon" }),
    },
    "legacy publishable key for another project": {
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: legacyKey({
        ref: OTHER_REF,
        role: "anon",
      }),
    },
  };
  for (const [name, overrides] of Object.entries(invalid)) {
    const factory = recordingFactory();
    const environment = boundEnvironment(overrides);
    assert.equal(
      await createRegistrationProvisioning(environment, factory.create),
      null,
      name,
    );
    assert.equal(
      await createConfirmationDispatch(environment, factory.create),
      null,
      name,
    );
    assert.deepEqual(factory.made, [], name);
  }
  // With no configuration at all, the deployed defaults are unbound too.
  for (const name of [
    "NEXT_PUBLIC_SUPABASE_URL",
    "ROSUNO_SUPABASE_ADMIN_KEY",
    "ROSUNO_SUPABASE_EXPECTED_PROJECT_REF",
  ]) {
    assert.equal(process.env[name], undefined, name);
  }
  assert.equal(await createRegistrationProvisioning(), null);
  assert.equal(await createConfirmationDispatch(), null);
});

test("26. a verified binding builds a cookie-free, session-free client per port, and the privileged key never reaches the dispatch client", async () => {
  for (const environment of [
    boundEnvironment(),
    boundEnvironment({ NEXT_PUBLIC_SUPABASE_URL: `${PROJECT_URL}/` }),
    boundEnvironment({
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: legacyKey({
        ref: PROJECT_REF,
        role: "anon",
      }),
      ROSUNO_SUPABASE_ADMIN_KEY: legacyKey({
        ref: PROJECT_REF,
        role: "service_role",
      }),
    }),
  ]) {
    const factory = recordingFactory();
    const provisioning = await createRegistrationProvisioning(
      environment,
      factory.create,
    );
    const dispatch = await createConfirmationDispatch(
      environment,
      factory.create,
    );
    assert.ok(Object.isFrozen(provisioning));
    assert.ok(Object.isFrozen(dispatch));
    assert.deepEqual(Object.keys(provisioning), [
      "createAccount",
      "readAccount",
      "usersOf",
      "insertPendingUser",
      "clientProfilesOf",
      "insertClientProfile",
      "activatePendingUser",
    ]);
    assert.deepEqual(Object.keys(dispatch), ["requestSignupConfirmation"]);
    const options = {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    };
    // The same verified project origin for both; nothing else in options:
    // no cookies, storage, headers, or session.
    assert.deepEqual(factory.made, [
      [PROJECT_URL, environment.ROSUNO_SUPABASE_ADMIN_KEY, options],
      [PROJECT_URL, environment.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, options],
    ]);
    // Neither port exposes key material or a client.
    for (const port of [provisioning, dispatch]) {
      const visible = JSON.stringify(ownData(port), (_key, item) =>
        typeof item === "function" ? "function" : item,
      );
      assert.equal(
        visible.includes(environment.ROSUNO_SUPABASE_ADMIN_KEY),
        false,
      );
      assert.equal(visible.includes(PROJECT_REF), false);
    }
  }
});

// A synthetic in-memory Auth and REST API, reached only through the fetch
// the client is given. It records every request as sent.
function syntheticProviderApi() {
  const requests = [];
  const user = (overrides = {}) => ({
    id: uuid(1),
    aud: "authenticated",
    role: "authenticated",
    email: EMAIL,
    created_at: CONFIRMED_AT,
    ...overrides,
  });
  const routes = {
    "POST /auth/v1/admin/users": () => [200, user()],
    [`GET /auth/v1/admin/users/${uuid(1)}`]: () => [200, user()],
    "GET /rest/v1/users": () => [200, []],
    "POST /rest/v1/users": () => [
      201,
      [
        {
          id: uuid(1001),
          auth_user_id: uuid(1),
          account_state: "pending_verification",
        },
      ],
    ],
    "GET /rest/v1/client_profiles": () => [200, []],
    "POST /rest/v1/client_profiles": () => [
      201,
      [{ id: uuid(2001), user_id: uuid(1001) }],
    ],
    "PATCH /rest/v1/users": () => [
      200,
      [{ id: uuid(1001), auth_user_id: uuid(1), account_state: "active" }],
    ],
    "POST /auth/v1/resend": () => [200, {}],
  };
  const fetch = async (input, init = {}) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body =
      request.method === "GET" || request.method === "HEAD"
        ? ""
        : await request.text();
    requests.push({
      method: request.method,
      url,
      headers: request.headers,
      body,
    });
    const route = routes[`${request.method} ${url.pathname}`];
    const [status, payload] =
      route === undefined ? [404, { message: "not found" }] : route(url);
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { requests, routes, fetch, user };
}

function factoryOver(api) {
  return (url, key, options) =>
    createClient(url, key, { ...options, global: { fetch: api.fetch } });
}

test("27. through the installed client, Admin creation sends exactly the email, password, and email_confirm false with the privileged key and no cookie", async () => {
  const api = syntheticProviderApi();
  const provisioning = await createRegistrationProvisioning(
    boundEnvironment(),
    factoryOver(api),
  );
  const created = await provisioning.createAccount(
    Object.freeze({ email: EMAIL, password: PHRASE }),
    "client",
  );
  assert.deepEqual(created, {
    kind: "created",
    account: { id: uuid(1), email: EMAIL, emailConfirmedAt: undefined },
  });
  const [request] = api.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url.href, `${PROJECT_URL}/auth/v1/admin/users`);
  // DEV-001: the registration path hint travels only as the account's user
  // metadata, under its one fixed key; it is never app metadata, a role or
  // a confirmation override.
  assert.deepEqual(JSON.parse(request.body), {
    email: EMAIL,
    password: PHRASE,
    email_confirm: false,
    user_metadata: { rosuno_registration_path: "client" },
  });
  await provisioning.createAccount(
    Object.freeze({ email: EMAIL, password: PHRASE }),
    "attorney",
  );
  assert.deepEqual(JSON.parse(api.requests.at(-1).body), {
    email: EMAIL,
    password: PHRASE,
    email_confirm: false,
    user_metadata: { rosuno_registration_path: "attorney" },
  });
  assert.equal(request.headers.get("authorization"), `Bearer ${ADMIN}`);
  assert.equal(request.headers.get("apikey"), ADMIN);
  assert.equal(request.headers.get("cookie"), null);
  // The provider's answers map to fixed outcomes: a client error created
  // nothing, anything else is unknown.
  for (const [status, expected] of [
    [422, { kind: "rejected" }],
    [400, { kind: "rejected" }],
    [429, { kind: "rejected" }],
    [500, { kind: "unknown" }],
    [503, { kind: "unknown" }],
  ]) {
    api.routes["POST /auth/v1/admin/users"] = () => [
      status,
      { code: "synthetic", msg: DETAIL },
    ];
    assert.deepEqual(
      await provisioning.createAccount({ email: EMAIL, password: PHRASE }),
      expected,
    );
  }
  api.routes["POST /auth/v1/admin/users"] = () => [200, api.user()];
  const reread = await provisioning.readAccount(uuid(1));
  assert.deepEqual(reread, {
    kind: "account",
    account: { id: uuid(1), email: EMAIL, emailConfirmedAt: undefined },
  });
  assert.equal(
    api.requests.at(-1).url.href,
    `${PROJECT_URL}/auth/v1/admin/users/${uuid(1)}`,
  );
});

test("28. through the installed client, the User and profile operations use only exact keys and the conditional pending update", async () => {
  const api = syntheticProviderApi();
  const provisioning = await createRegistrationProvisioning(
    boundEnvironment(),
    factoryOver(api),
  );
  const accountId = uuid(1);
  const userId = uuid(1001);
  assert.deepEqual(await provisioning.usersOf(accountId), {
    kind: "rows",
    rows: [],
  });
  assert.deepEqual(await provisioning.insertPendingUser(accountId, "A B"), {
    kind: "rows",
    rows: [
      {
        id: userId,
        auth_user_id: accountId,
        account_state: "pending_verification",
      },
    ],
  });
  assert.deepEqual(await provisioning.clientProfilesOf(userId), {
    kind: "rows",
    rows: [],
  });
  assert.deepEqual(await provisioning.insertClientProfile(userId), {
    kind: "rows",
    rows: [{ id: uuid(2001), user_id: userId }],
  });
  assert.deepEqual(await provisioning.activatePendingUser(userId, accountId), {
    kind: "rows",
    rows: [{ id: userId, auth_user_id: accountId, account_state: "active" }],
  });
  const sent = api.requests.map(({ method, url, body }) => [
    method,
    url.pathname,
    Object.fromEntries(url.searchParams),
    body === "" ? null : JSON.parse(body),
  ]);
  assert.deepEqual(sent, [
    [
      "GET",
      "/rest/v1/users",
      {
        select: "id,auth_user_id,account_state",
        auth_user_id: `eq.${accountId}`,
        limit: "2",
      },
      null,
    ],
    [
      "POST",
      "/rest/v1/users",
      { select: "id,auth_user_id,account_state" },
      // DEV-001: with the display name the sign-up form's names make.
      {
        auth_user_id: accountId,
        display_name: "A B",
        account_state: "pending_verification",
      },
    ],
    [
      "GET",
      "/rest/v1/client_profiles",
      { select: "id,user_id", user_id: `eq.${userId}`, limit: "2" },
      null,
    ],
    [
      "POST",
      "/rest/v1/client_profiles",
      { select: "id,user_id" },
      { user_id: userId },
    ],
    [
      "PATCH",
      "/rest/v1/users",
      {
        select: "id,auth_user_id,account_state",
        id: `eq.${userId}`,
        auth_user_id: `eq.${accountId}`,
        account_state: "eq.pending_verification",
      },
      { account_state: "active" },
    ],
  ]);
  for (const { headers } of api.requests) {
    assert.equal(headers.get("authorization"), `Bearer ${ADMIN}`);
    assert.equal(headers.get("cookie"), null);
  }
  // A failed database answer is unreadable, never an empty result.
  api.routes["GET /rest/v1/users"] = () => [500, { message: DETAIL }];
  assert.deepEqual(await provisioning.usersOf(accountId), {
    kind: "unreadable",
  });
  api.routes["POST /rest/v1/users"] = () => [
    409,
    { code: "23505", message: DETAIL },
  ];
  assert.deepEqual(await provisioning.insertPendingUser(accountId, "A B"), {
    kind: "unreadable",
  });
});

test("29. through the installed client, the confirmation request is one unprivileged signup resend with no redirect", async () => {
  const api = syntheticProviderApi();
  const dispatch = await createConfirmationDispatch(
    boundEnvironment(),
    factoryOver(api),
  );
  assert.equal(await dispatch.requestSignupConfirmation(EMAIL), true);
  assert.equal(api.requests.length, 1);
  const [request] = api.requests;
  assert.equal(request.method, "POST");
  assert.equal(
    request.url.origin + request.url.pathname,
    `${PROJECT_URL}/auth/v1/resend`,
  );
  assert.equal(request.url.search, "");
  const body = JSON.parse(request.body);
  assert.equal(body.email, EMAIL);
  assert.equal(body.type, "signup");
  assert.equal(Object.hasOwn(body, "redirect_to"), false);
  assert.equal(request.headers.get("apikey"), PUBLISHABLE);
  assert.notEqual(request.headers.get("authorization"), `Bearer ${ADMIN}`);
  assert.equal(request.headers.get("cookie"), null);
  api.routes["POST /auth/v1/resend"] = () => [429, { msg: DETAIL }];
  assert.equal(await dispatch.requestSignupConfirmation(EMAIL), false);
});

// ---------------------------------------------------------------------------
// 2 and 3. The confirmation route handler
// ---------------------------------------------------------------------------

async function withOrigin(value, run) {
  const previous = process.env.ROSUNO_AUTH_PUBLIC_ORIGIN;
  if (value === undefined) {
    delete process.env.ROSUNO_AUTH_PUBLIC_ORIGIN;
  } else {
    process.env.ROSUNO_AUTH_PUBLIC_ORIGIN = value;
  }
  try {
    return await run();
  } finally {
    if (previous === undefined) {
      delete process.env.ROSUNO_AUTH_PUBLIC_ORIGIN;
    } else {
      process.env.ROSUNO_AUTH_PUBLIC_ORIGIN = previous;
    }
  }
}

function assertProtected(response) {
  assert.equal(response.headers.get("cache-control"), "no-store, max-age=0");
  // MVP-001 S1: strict-origin (origin-only Referer, real Origin on POST).
  assert.equal(response.headers.get("referrer-policy"), "strict-origin");
  assert.equal(
    response.headers.get("x-robots-tag"),
    "noindex, nofollow, noarchive",
  );
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.match(
    response.headers.get("content-security-policy"),
    /^default-src 'none';/,
  );
  // DEV-001 release 4: the policy admits exactly the one first-party
  // stylesheet and the self-hosted fonts it names, instead of inline styles:
  // still no script, image, frame, connection or outside resource.
  assert.equal(
    response.headers.get("content-security-policy"),
    "default-src 'none'; style-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  assert.equal(response.headers.get("set-cookie"), null);
}

async function pageOf(response) {
  assertProtected(response);
  assert.equal(
    response.headers.get("content-type"),
    "text/html; charset=utf-8",
  );
  const html = await response.text();
  // First-party only: no script, outside resource, or absolute URL.
  // DEV-001 release 4: the one link is the page's own static stylesheet,
  // by its fixed first-party path; no inline style remains.
  const stylesheet = '<link rel="stylesheet" href="/styles/confirm.css">';
  assert.equal(html.split(stylesheet).length, 2);
  assert.doesNotMatch(
    html.replace(stylesheet, ""),
    /<script\b|<link\b|<img\b|<iframe\b|<style\b|\sstyle=|https?:|\bsrc=/i,
  );
  // The brand's one link returns home.
  assert.ok(
    html.includes(
      '<header class="bar"><a class="brand" href="/"><span class="mark" aria-hidden="true"></span>rosuno</a></header>',
    ),
  );
  assert.match(
    html,
    /<meta name="robots" content="noindex, nofollow, noarchive">/,
  );
  assert.match(html, /<meta name="referrer" content="strict-origin">/);
  assert.doesNotMatch(
    html,
    /no-referrer|unsafe-url|same-origin|origin-when-cross-origin/,
  );
  return html;
}

const confirmLink = (query) => new Request(`${ORIGIN}/auth/confirm${query}`);

test("30. GET renders only: a well-formed link gets one explicit POST form, with the token only in its hidden field", async () => {
  await withOrigin(ORIGIN, async () => {
    for (const query of [
      `?token_hash=${LINK_HASH}&type=email`,
      `?type=email&token_hash=${LINK_HASH}`,
    ]) {
      // Repeated GETs, as a scanner or prefetch would send, all render the
      // same page and change nothing.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const response = confirmRoute.GET(confirmLink(query));
        assert.equal(response.status, 200);
        const html = await pageOf(response);
        assert.equal(html.match(/<form\b/g).length, 1);
        assert.match(html, /<form method="post" action="\/auth\/confirm">/);
        assert.match(
          html,
          new RegExp(
            `<input type="hidden" name="token_hash" value="${LINK_HASH}">\\n<input type="hidden" name="type" value="email">\\n<button type="submit">Confirm email address</button>`,
          ),
        );
        assert.equal(html.split(LINK_HASH).length, 2);
      }
    }
    // Without a token, it offers only the explicit resume action.
    for (const query of ["", "?"]) {
      const response = confirmRoute.GET(confirmLink(query));
      assert.equal(response.status, 200);
      const html = await pageOf(response);
      assert.match(
        html,
        /<input type="hidden" name="intent" value="resume">\n<button type="submit">Finish setup<\/button>/,
      );
      assert.doesNotMatch(html, /token_hash/);
    }
  });
});

test("31. GET refuses malformed, repeated, unknown, or extra query values, and an unconfigured or foreign origin, without echoing the token", async () => {
  await withOrigin(ORIGIN, async () => {
    for (const query of [
      `?token_hash=${LINK_HASH}`,
      "?type=email",
      `?token_hash=${LINK_HASH}&type=signup`,
      `?token_hash=${LINK_HASH}&type=recovery`,
      `?token_hash=${LINK_HASH}&type=email&type=email`,
      `?token_hash=${LINK_HASH}&token_hash=${LINK_HASH}&type=email`,
      `?token_hash=${LINK_HASH}&type=email&next=%2Felsewhere`,
      `?token_hash=${LINK_HASH}&type=email&redirect_to=https%3A%2F%2Felsewhere.invalid`,
      `?token_hash=${LINK_HASH}&type=email&code=${LINK_HASH}`,
      `?token_hash=${LINK_HASH}<script>&type=email`,
      `?token_hash=${"5f".repeat(5)}&type=email`,
      `?token_hash=${"5f".repeat(65)}&type=email`,
      "?intent=resume",
      `?code=${LINK_HASH}`,
    ]) {
      const response = confirmRoute.GET(confirmLink(query));
      assert.equal(response.status, 400, query);
      const html = await pageOf(response);
      assert.doesNotMatch(html, /<form\b/);
      assert.equal(html.includes(LINK_HASH), false);
      assert.equal(html.includes("5f5f5f5f5f"), false);
    }
  });
  for (const configured of [
    undefined,
    "",
    "app.synthetic.invalid",
    `${ORIGIN}/`,
    `${ORIGIN}/auth`,
    "ftp://app.synthetic.invalid",
    "HTTPS://APP.SYNTHETIC.INVALID",
  ]) {
    await withOrigin(configured, async () => {
      const response = confirmRoute.GET(
        confirmLink(`?token_hash=${LINK_HASH}&type=email`),
      );
      assert.equal(response.status, 503);
      const html = await pageOf(response);
      assert.doesNotMatch(html, /<form\b/);
      assert.equal(html.includes(LINK_HASH), false);
    });
  }
  await withOrigin("https://other.synthetic.invalid", async () => {
    const response = confirmRoute.GET(
      confirmLink(`?token_hash=${LINK_HASH}&type=email`),
    );
    assert.equal(response.status, 503);
    assert.equal((await pageOf(response)).includes(LINK_HASH), false);
  });
});

function confirmPost(body, headers = {}) {
  return new Request(`${ORIGIN}/auth/confirm`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/x-www-form-urlencoded",
      "sec-fetch-site": "same-origin",
      ...headers,
    },
    body,
  });
}

test("32. POST requires the configured origin, a same-origin form, and exactly the rendered fields", async () => {
  const valid = `token_hash=${LINK_HASH}&type=email`;
  await withOrigin(ORIGIN, async () => {
    for (const headers of [
      { origin: "https://elsewhere.synthetic.invalid" },
      { origin: "null" },
      { origin: `${ORIGIN}/` },
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
    ]) {
      const response = await confirmRoute.POST(confirmPost(valid, headers));
      assert.equal(response.status, 403, JSON.stringify(headers));
      assert.equal((await pageOf(response)).includes(LINK_HASH), false);
    }
    const missingOrigin = new Request(`${ORIGIN}/auth/confirm`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: valid,
    });
    assert.equal((await confirmRoute.POST(missingOrigin)).status, 403);
    const foreignTarget = new Request(
      "https://other.synthetic.invalid/auth/confirm",
      {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: valid,
      },
    );
    assert.equal((await confirmRoute.POST(foreignTarget)).status, 403);
    for (const [body, headers] of [
      [valid, { "content-type": "application/json" }],
      [valid, { "content-type": "multipart/form-data; boundary=x" }],
      [`${valid}&next=%2Felsewhere`, {}],
      [`${valid}&redirect_to=x`, {}],
      [`${valid}&type=email`, {}],
      [`token_hash=${LINK_HASH}&type=signup`, {}],
      [`token_hash=${LINK_HASH}`, {}],
      ["type=email", {}],
      [`token_hash=short&type=email`, {}],
      ["intent=resume&intent=resume", {}],
      [`intent=resume&token_hash=${LINK_HASH}`, {}],
      ["intent=other", {}],
      ["", {}],
      [`${valid}&padding=${"x".repeat(1100)}`, {}],
      [valid, { "content-length": "999999" }],
    ]) {
      const response = await confirmRoute.POST(confirmPost(body, headers));
      assert.equal(response.status, 400, body.slice(0, 40));
      assert.equal((await pageOf(response)).includes(LINK_HASH), false);
    }
  });
  await withOrigin(undefined, async () => {
    const response = await confirmRoute.POST(confirmPost(valid));
    assert.equal(response.status, 503);
  });
});

test("32a. MVP-001 S1: behind a proxy, the internal listener target is accepted only with the browser's exact configured Origin from a same-origin form; lookalike targets stay refused", async () => {
  const valid = `token_hash=${LINK_HASH}&type=email`;
  // `next start` reports its own loopback listener as the request URL,
  // whatever public host the browser used. P2-926: bound to the unspecified
  // address (Replit's `next start --hostname 0.0.0.0`), it reports
  // 0.0.0.0:<port> as the host, with the forwarded protocol's scheme (https
  // behind Replit's edge). Those forms are accepted on the same terms
  // (http://0.0.0.0:3000 was formerly listed below as a lookalike); every
  // internal-target assertion applies to them.
  const internal = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://[::1]:3000",
    "http://localhost",
    "http://0.0.0.0:3000",
    "http://0.0.0.0",
    "https://0.0.0.0:3000",
    "https://0.0.0.0",
  ];
  // `http://00.0.0.0:3000` is not listed: Request normalizes it to
  // http://0.0.0.0:3000 before the route receives it.
  const lookalikes = [
    "https://localhost:3000",
    "http://localhost.synthetic.invalid:3000",
    "http://127.0.0.2:3000",
    "http://10.0.0.5:3000",
    "https://other.synthetic.invalid",
    "http://0.0.0.0.synthetic.invalid:3000",
    "http://0.0.0.1:3000",
    "https://0.0.0.1:3000",
  ];
  const post = (target, headers = {}) =>
    new Request(`${target}/auth/confirm`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/x-www-form-urlencoded",
        "sec-fetch-site": "same-origin",
        ...headers,
      },
      body: valid,
    });
  await withOrigin(ORIGIN, async () => {
    const direct = await confirmRoute.POST(confirmPost(valid));
    for (const target of internal) {
      // GET renders the same confirmation form as a direct request.
      const page = confirmRoute.GET(
        new Request(
          `${target}/auth/confirm?token_hash=${LINK_HASH}&type=email`,
        ),
      );
      assert.equal(page.status, 200, target);
      assert.equal((await pageOf(page)).split(LINK_HASH).length, 2, target);
      // POST passes the origin checks exactly as a direct request does.
      const proxied = await confirmRoute.POST(post(target));
      assert.equal(proxied.status, direct.status, target);
      // The browser Origin and Sec-Fetch-Site checks still apply in full.
      for (const headers of [
        { origin: "https://elsewhere.synthetic.invalid" },
        { origin: target },
        { origin: "null" },
        { origin: `${ORIGIN}/` },
        { "sec-fetch-site": "cross-site" },
        { "sec-fetch-site": "same-site" },
      ]) {
        const response = await confirmRoute.POST(post(target, headers));
        assert.equal(
          response.status,
          403,
          `${target} ${JSON.stringify(headers)}`,
        );
        assert.equal((await pageOf(response)).includes(LINK_HASH), false);
      }
      const missingOrigin = new Request(`${target}/auth/confirm`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: valid,
      });
      assert.equal((await confirmRoute.POST(missingOrigin)).status, 403);
    }
    for (const target of lookalikes) {
      const page = confirmRoute.GET(
        new Request(
          `${target}/auth/confirm?token_hash=${LINK_HASH}&type=email`,
        ),
      );
      assert.equal(page.status, 503, target);
      assert.equal((await pageOf(page)).includes(LINK_HASH), false);
      const response = await confirmRoute.POST(post(target));
      assert.equal(response.status, 403, target);
    }
  });
  // An unconfigured origin is still unavailable, even on the listener.
  await withOrigin(undefined, async () => {
    for (const listener of [
      "http://localhost:3000",
      "http://0.0.0.0:3000",
      "https://0.0.0.0:3000",
    ]) {
      assert.equal(
        confirmRoute.GET(
          new Request(
            `${listener}/auth/confirm?token_hash=${LINK_HASH}&type=email`,
          ),
        ).status,
        503,
        listener,
      );
      assert.equal(
        (await confirmRoute.POST(post(listener))).status,
        503,
        listener,
      );
    }
  });
});

test("33. a well-formed POST without a bound provider and project fails closed: no redirect, no cookie, no token echo", async () => {
  await withOrigin(ORIGIN, async () => {
    for (const body of [
      `token_hash=${LINK_HASH}&type=email`,
      "intent=resume",
    ]) {
      const response = await confirmRoute.POST(confirmPost(body));
      assert.equal(response.status, 400);
      assert.equal(response.headers.get("location"), null);
      const html = await pageOf(response);
      assert.match(html, /<h1>We couldn&#39;t confirm your account<\/h1>/);
      assert.equal(html.includes(LINK_HASH), false);
    }
  });
});

// ---------------------------------------------------------------------------
// 10 and 11. Source contracts for the framework-bound files
// ---------------------------------------------------------------------------

test("34. the route handler is web-standard, fixed-destination, and verifies a token only on POST, once", () => {
  const source = read("app/auth/confirm/route.ts");
  const code = codeOf(source);
  assert.deepEqual(importsOf(source), [
    "../../../src/application/client-registration.ts",
    "../../../src/infrastructure/identity/registration-provisioning.ts",
    "../../../src/infrastructure/identity/server-session-source.ts",
  ]);
  assert.doesNotMatch(source, /["']use (?:client|server)["']/);
  assert.deepEqual(
    [...code.matchAll(/^export (?:async function|function|const) (\w+)/gm)].map(
      (match) => match[1],
    ),
    ["dynamic", "GET", "POST"],
  );
  assert.match(code, /^export const dynamic = "force-dynamic";$/m);
  // The only destinations are the two fixed first-party paths, built on the
  // configured origin. DEV-001: a confirmed account goes to the fixed
  // workspace route (the centralized routing module), not the home page.
  assert.deepEqual(
    [...code.matchAll(/redirectTo\("([^"]*)", origin\)/g)].map(
      (match) => match[1],
    ),
    ["/workspace", "/sign-in"],
  );
  assert.match(code, /location: new URL\(path, origin\)\.href/);
  // The configured origin is the only authority; Host and forwarding headers
  // are never read, and nothing caller-supplied chooses a destination.
  assert.equal(
    code.match(/process\.env\.\w+/g).join(),
    "process.env.ROSUNO_AUTH_PUBLIC_ORIGIN",
  );
  assert.doesNotMatch(
    code,
    /x-forwarded|headers\.get\("host"\)|redirect_to|returnTo|callbackUrl|\bconsole\b|getSession\b|exchangeCodeForSession|signInWith|\.signUp\b|admin\./i,
  );
  assert.equal(code.match(/\.verifyOtp\(/g).length, 1);
  assert.match(
    code,
    /client\.auth\.verifyOtp\(\{\n {8}token_hash: tokenHash,\n {8}type: "email",\n {6}\}\)/,
  );
  // The fresh user read uses the verified session's own credential, with no
  // caller-supplied identifier.
  assert.match(code, /await client\.auth\.getUser\(verifiedJwt\)/);
  assert.match(
    code,
    /currentUser: async \(\) => userReadOf\(await client\.auth\.getUser\(\)\)/,
  );
  // The request-scoped client is loaded on POST only; GET builds nothing.
  assert.equal(code.match(/\bimport\s*\(/g).length, 1);
  assert.match(
    code,
    /await import\(\s*"\.\.\/\.\.\/\.\.\/src\/infrastructure\/identity\/supabase-server\.ts"\s*\)/,
  );
  // The token is never logged, stored, forwarded, or put anywhere but the
  // hidden field it arrived for.
  assert.equal(code.match(/name="token_hash"/g).length, 1);
  assert.doesNotMatch(
    code,
    /localStorage|sessionStorage|setHeader|searchParams\.toString|\.search\b/,
  );
});

// P2-007 (Revision 5), P2-923: the action imports exactly the original
// registration boundary, the server-only abuse-control adapter, the
// privileged module for its unchanged port builders and narrow quota
// capability, and (P2-923, owner DECISION C) the server-only trusted
// ingress, the one source of a client address. The action itself still
// imports no request transport such as next/headers and reads no header,
// forwarding header, socket, or literal address.
function assertRegistrationActionContract(source) {
  const code = codeOf(source);
  assert.match(source, /^"use server";\n/);
  assert.deepEqual(importsOf(source), [
    "../../src/application/client-registration.ts",
    "../../src/infrastructure/identity/registration-abuse-control.ts",
    "../../src/infrastructure/identity/registration-provisioning.ts",
    "../../src/infrastructure/identity/trusted-ingress.ts",
  ]);
  // DEV-001 release 4: the module also names the resend boundary and its
  // state type.
  assert.match(
    code,
    /^import \{\n {2}registerClientAccount,\n {2}resendSignupConfirmation,\n {2}type RegistrationState,\n {2}type ResendState,\n\} from "\.\.\/\.\.\/src\/application\/client-registration\.ts";\nimport \{ createRegistrationAbuseControl \} from "\.\.\/\.\.\/src\/infrastructure\/identity\/registration-abuse-control\.ts";\nimport \{\n {2}createConfirmationDispatch,\n {2}createRegistrationProvisioning,\n {2}decideQuotaRpc,\n\} from "\.\.\/\.\.\/src\/infrastructure\/identity\/registration-provisioning\.ts";\nimport \{ trustedClientAddress \} from "\.\.\/\.\.\/src\/infrastructure\/identity\/trusted-ingress\.ts";$/m,
  );
  // DEV-001 release 4: exactly two actions: registration, and the resend
  // request for another confirmation email.
  assert.deepEqual(
    [...code.matchAll(/\bexport\b[^\n]*/g)].map((match) => match[0]),
    [
      "export async function register(",
      "export async function resendConfirmation(",
    ],
  );
  // A new abuse control is built inside each call, with the address the
  // trusted ingress establishes for that request (or none) and only the
  // narrow quota capability; the other ports and the form pass through
  // unchanged. DEV-001 release 4: the resend action is wired the same way,
  // with only the unprivileged confirmation dispatch (no provisioning).
  assert.match(
    code,
    /\nexport async function register\(\n {2}_previous: RegistrationState,\n {2}formData: FormData,\n\): Promise<RegistrationState> \{\n {2}return registerClientAccount\(\n {4}\{\n {6}abuseControl: createRegistrationAbuseControl\(\{\n {8}trustedClientAddress: await trustedClientAddress\(\),\n {8}decideQuota: decideQuotaRpc,\n {6}\}\),\n {6}provisioning: \(\) => createRegistrationProvisioning\(\),\n {6}dispatch: \(\) => createConfirmationDispatch\(\),\n {4}\},\n {4}formData,\n {2}\);\n\}\nexport async function resendConfirmation\(\n {2}_previous: ResendState,\n {2}formData: FormData,\n\): Promise<ResendState> \{\n {2}return resendSignupConfirmation\(\n {4}\{\n {6}abuseControl: createRegistrationAbuseControl\(\{\n {8}trustedClientAddress: await trustedClientAddress\(\),\n {8}decideQuota: decideQuotaRpc,\n {6}\}\),\n {6}dispatch: \(\) => createConfirmationDispatch\(\),\n {4}\},\n {4}formData,\n {2}\);\n\}\n$/,
  );
  assert.equal(code.match(/\bcreateRegistrationAbuseControl\(/g).length, 2);
  assert.equal(code.match(/\btrustedClientAddress\(/g).length, 2);
  assert.equal(code.match(/\bcreateRegistrationProvisioning\(/g).length, 1);
  assert.equal(code.match(/\bawait\b/g).length, 2);
  assert.equal(code.match(/\b_previous\b/g).length, 2);
  assert.equal(code.match(/\bformData\b/g).length, 4);
  assert.doesNotMatch(
    code,
    /formData\.get|redirect|revalidate|cookies|headers|searchParams|process\.env|\bconsole\b|signUp|allow"/,
  );
  // No client address, forwarding header, socket, or literal address is a
  // source of trust here.
  assert.doesNotMatch(
    code,
    /forwarded|x-real-ip|connecting-ip|client-ip|remoteAddress|socket|\brequest\b|\bip\b|\d+\.\d+\.\d+\.\d+|::/i,
  );
  // P2-923: no header API and no other address source, the default-deny
  // constant included, appears in the action.
  assert.doesNotMatch(
    code,
    /next\/headers|headers\(\)|trustedClientAddressOf|NO_TRUSTED_CLIENT_ADDRESS|NO_TRUSTED_ABUSE_CONTROL/,
  );
}

test("35. the sign-up server action is POST-only, takes its client address only from the trusted ingress (none otherwise), and hands the form to the application boundary unread", async () => {
  const source = read("app/sign-up/actions.ts");
  assertRegistrationActionContract(source);
  // Representative forbidden variants fail the same contract.
  const wiring =
    "abuseControl: createRegistrationAbuseControl({\n        trustedClientAddress: await trustedClientAddress(),\n        decideQuota: decideQuotaRpc,\n      }),";
  const address = "trustedClientAddress: await trustedClientAddress(),";
  assert.ok(source.includes(wiring));
  const forbidden = {
    "allow fallback": source.replace(
      wiring,
      'abuseControl: { decide: async () => "allow" },',
    ),
    "previous default-deny wiring": source.replace(
      wiring,
      "abuseControl: NO_TRUSTED_ABUSE_CONTROL,",
    ),
    "forwarded header as address": source
      .replace(
        '"use server";\n',
        '"use server";\nimport { headers } from "next/headers";\n',
      )
      .replace(
        address,
        'trustedClientAddress: (await headers()).get("x-forwarded-for"),',
      ),
    "literal address": source.replace(
      address,
      'trustedClientAddress: "192.0.2.10",',
    ),
    "shared module-level control": source
      .replace(
        "// The previous state",
        "const shared = createRegistrationAbuseControl({\n  trustedClientAddress: await trustedClientAddress(),\n  decideQuota: decideQuotaRpc,\n});\n\n// The previous state",
      )
      .replace(wiring, "abuseControl: shared,"),
    // P2-923: every way around the trusted ingress fails the same contract.
    "trusted ingress parser on a raw header": source
      .replace(
        '"use server";\n',
        '"use server";\nimport { headers } from "next/headers";\n',
      )
      .replace(
        address,
        'trustedClientAddress: trustedClientAddressOf(\n          (await headers()).get("x-forwarded-for"),\n        ),',
      ),
    "another header as address": source.replace(
      address,
      'trustedClientAddress: (await import("next/headers")).headers().get("x-real-ip"),',
    ),
    "address from the form": source.replace(
      address,
      'trustedClientAddress: String(formData.get("client")),',
    ),
    "address cached at module level": source
      .replace(
        "// The previous state",
        "const cached = await trustedClientAddress();\n\n// The previous state",
      )
      .replace(address, "trustedClientAddress: cached,"),
    "ingress dropped for default-deny constant": source.replace(
      address,
      "trustedClientAddress: null,",
    ),
    "form field read": source.replace(
      "    formData,\n  );",
      '    formData,\n  ).then((state) => (formData.get("email"), state));',
    ),
    "second export": `${source}\nexport async function registerDirect() {}\n`,
    "missing directive": source.replace('"use server";\n', ""),
    "deployment input": source.replace(
      "decideQuota: decideQuotaRpc,",
      "decideQuota: decideQuotaRpc,\n        override: process.env.REGISTRATION_OVERRIDE,",
    ),
  };
  for (const [name, variant] of Object.entries(forbidden)) {
    assert.notEqual(variant, source, name);
    assert.throws(
      () => assertRegistrationActionContract(variant),
      assert.AssertionError,
      name,
    );
  }
  // With every runtime input bound and the quota configured, the action still
  // refuses a valid form before any quota, Admin, or database request when the
  // trusted ingress establishes no address (here, outside any request). All
  // values are synthetic and restored.
  const key = Buffer.alloc(32, 0x5a).toString("base64");
  const configured = {
    ...boundEnvironment(),
    REGISTRATION_QUOTA_IP_MAX_PER_HOUR: "10",
    REGISTRATION_QUOTA_IDENTITY_MAX_PER_DAY: "10",
    REGISTRATION_QUOTA_GLOBAL_MAX_PER_HOUR: "120",
    REGISTRATION_QUOTA_HMAC_SECRET: key,
  };
  const previous = Object.fromEntries(
    Object.keys(configured).map((name) => [name, process.env[name]]),
  );
  const previousFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (...args) => {
    requests.push(args);
    return new Response("{}", { status: 500 });
  };
  try {
    Object.assign(process.env, configured);
    const { register } = await import("../app/sign-up/actions.ts");
    assertExactly(
      await register(INITIAL_REGISTRATION_STATE, validForm()),
      UNAVAILABLE,
    );
    assert.deepEqual(requests, []);
  } finally {
    globalThis.fetch = previousFetch;
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
});

test("35a. DEV-001 release 4: a request for another confirmation email reads only the email address, needs an allowing abuse decision, and answers one neutral result for every address", async () => {
  const {
    INITIAL_RESEND_STATE,
    resendSignupConfirmation,
    validateResendEmail,
  } = registration;
  assertExactly(INITIAL_RESEND_STATE, { status: "idle" });
  const REQUESTED = { status: "requested" };
  // One stand-in per run: the decision it answers and the dispatch it
  // builds, recording every call.
  const run = async (payload, options = {}) => {
    const { dispatch } = options;
    const gate = abuseControl(
      "decision" in options ? options.decision : "allow",
    );
    const sent = [];
    let built = 0;
    const state = await resendSignupConfirmation(
      {
        abuseControl: gate.control,
        dispatch: async () => {
          built += 1;
          return dispatch === undefined
            ? {
                requestSignupConfirmation: async (email) => {
                  sent.push(email);
                  return true;
                },
              }
            : dispatch(sent);
        },
      },
      payload,
    );
    return { state, asked: gate.asked, sent, built };
  };
  // Allowed: exactly one provider request for the address in lower case,
  // and the neutral answer.
  const mixed = "Applicant@Synthetic.invalid";
  const allowed = await run(
    form([
      ["email", `  ${mixed}  `],
      ["password", PHRASE],
      ["role", "staff"],
      ["redirect", "https://elsewhere.invalid/"],
    ]),
  );
  assertExactly(allowed.state, REQUESTED);
  assert.deepEqual(Reflect.ownKeys(allowed.state), ["status"]);
  assert.deepEqual(allowed.asked, [[{ email: mixed }]]);
  assert.deepEqual(allowed.sent, [mixed.toLowerCase()]);
  assert.equal(allowed.built, 1);
  // A provider refusal, a rate limit (HTTP 429 answers false), a throw, or
  // a malformed answer reads exactly the same, and nothing is retried.
  for (const answer of [
    async () => false,
    async () => {
      throw Object.assign(new Error(DETAIL), { status: 429 });
    },
    async () => DETAIL,
    async () => undefined,
  ]) {
    const result = await run(form([["email", EMAIL]]), {
      dispatch: (sent) => ({
        requestSignupConfirmation: async (email) => {
          sent.push(email);
          return answer();
        },
      }),
    });
    assertExactly(result.state, REQUESTED);
    assert.deepEqual(result.sent, [EMAIL]);
  }
  // Too many attempts reads like the provider's own rate limit: the same
  // neutral answer, and the provider is never asked.
  const throttled = await run(form([["email", EMAIL]]), {
    decision: "throttle",
  });
  assertExactly(throttled.state, REQUESTED);
  assert.deepEqual(throttled.sent, []);
  assert.equal(throttled.built, 0);
  // An unavailable, denying, missing, malformed, or throwing decision, or an
  // unbound dispatch, could not try at all: unavailable, which is the same
  // for every address, and the provider is never asked.
  for (const decision of [
    "unavailable",
    "deny",
    undefined,
    "ALLOW",
    new Error(DETAIL),
  ]) {
    const refused = await run(form([["email", EMAIL]]), { decision });
    assertExactly(refused.state, UNAVAILABLE);
    assert.deepEqual(refused.sent, []);
    assert.equal(refused.built, 0);
  }
  for (const dispatch of [
    () => null,
    () => {
      throw new Error(DETAIL);
    },
  ]) {
    const unbound = await run(form([["email", EMAIL]]), { dispatch });
    assertExactly(unbound.state, UNAVAILABLE);
    assert.deepEqual(unbound.sent, []);
  }
  // The address is validated exactly as registration validates it, before
  // any decision or provider call.
  for (const [payload, message] of [
    [form([]), "Enter your email address."],
    [form([["email", "   "]]), "Enter your email address."],
    [form([["email", "no-at-sign"]]), "Enter a valid email address."],
    [
      form([
        ["email", EMAIL],
        ["email", EMAIL],
      ]),
      "Enter a valid email address.",
    ],
    [form([["email", new Blob([EMAIL])]]), "Enter a valid email address."],
    [
      form([["email", `${"m".repeat(245)}@synthetic.invalid`]]),
      "Enter a valid email address.",
    ],
    [{ email: EMAIL }, "Enter your email address."],
  ]) {
    const invalid = await run(payload);
    assertExactly(invalid.state, {
      status: "invalid",
      fieldErrors: { email: [message] },
    });
    assert.deepEqual(invalid.asked, []);
    assert.equal(invalid.built, 0);
  }
  assert.deepEqual(validateResendEmail(form([["email", ` ${EMAIL} `]])), {
    ok: true,
    value: EMAIL,
  });
  // The previous state is not an input.
  assert.equal(resendSignupConfirmation.length, 2);
  // Outside a request the trusted ingress establishes no address, so the
  // action refuses before any quota or provider request, with every runtime
  // input bound. All values are synthetic and restored.
  const key = Buffer.alloc(32, 0x5a).toString("base64");
  const configured = {
    ...boundEnvironment(),
    REGISTRATION_QUOTA_IP_MAX_PER_HOUR: "10",
    REGISTRATION_QUOTA_IDENTITY_MAX_PER_DAY: "10",
    REGISTRATION_QUOTA_GLOBAL_MAX_PER_HOUR: "120",
    REGISTRATION_QUOTA_HMAC_SECRET: key,
  };
  const previous = Object.fromEntries(
    Object.keys(configured).map((name) => [name, process.env[name]]),
  );
  const previousFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (...args) => {
    requests.push(args);
    return new Response("{}", { status: 500 });
  };
  try {
    Object.assign(process.env, configured);
    const { resendConfirmation } = await import("../app/sign-up/actions.ts");
    assertExactly(
      await resendConfirmation(INITIAL_RESEND_STATE, form([["email", EMAIL]])),
      UNAVAILABLE,
    );
    assert.deepEqual(requests, []);
  } finally {
    globalThis.fetch = previousFetch;
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
});

test("36. the sign-up page is an accessible design-system form with show and hide controls and fixed messages only", () => {
  // DEV-001 release 6 (pass 17c1) re-pin: the page is a server page that
  // reads only the two query values the form always read (the starting path
  // and the checked booking continuation) and whether the deployment is
  // Staging or development, and hands them to the client form (form.tsx),
  // which holds every pin below; it reads no other request input, writes
  // nothing and never redirects.
  const page = read("app/sign-up/page.tsx");
  const pageCode = codeOf(page);
  assert.doesNotMatch(page, /["']use (?:client|server)["']/);
  assert.deepEqual(importsOf(page), [
    "../../src/application/sign-in-continuation.ts",
    "../../src/infrastructure/environment/environment-configuration.ts",
    "./form.tsx",
  ]);
  assert.ok(
    pageCode
      .replace(/\s+/g, " ")
      .includes(
        'const query = await searchParams; const queryPath = query.path === "attorney" ? "attorney" : "client"; return ( <SignUpForm key={queryPath} initialPath={queryPath} continuation={selectionContinuationOf(query.continuation)} environmentNote={isPreProductionEnvironment()} /> );',
      ),
  );
  assert.equal(pageCode.match(/searchParams/g).length, 3);
  assert.equal(pageCode.match(/\bquery\.continuation\b/g).length, 1);
  assert.doesNotMatch(
    pageCode,
    /headers\(|cookies\(|process\.env|redirect\(|useState|<form\b/,
  );
  const source = read("app/sign-up/form.tsx");
  const code = codeOf(source);
  assert.match(source, /^"use client";\n/);
  // DEV-001 release 4: react-dom only for the synchronous update that brings
  // the form back ("Use a different email"), and the registration feedback
  // panel that replaces the form once the neutral answer arrives.
  assert.deepEqual(importsOf(source), [
    "react",
    "react-dom",
    "../../src/application/client-registration.ts",
    "../../src/application/form-operation.ts",
    // DEV-001 release 4 (pass 15c): the booking continuation's own checks
    // (selectionContinuationOf rebuilds it; signInPathWith links back with it).
    "../../src/application/sign-in-continuation.ts",
    "../../src/presentation/design-system.tsx",
    "../../src/presentation/auth-frame.tsx",
    "../../src/presentation/form-entries.ts",
    "../../src/presentation/registration-feedback.tsx",
    "./actions.ts",
  ]);
  // DEV-001 release 6 (pass 17c1) re-pin: the continuation is rebuilt by
  // the page (selectionContinuationOf, pinned above); the form links back
  // with it.
  assert.match(
    code,
    /^import \{ signInPathWith \} from "\.\.\/\.\.\/src\/application\/sign-in-continuation\.ts";$/m,
  );
  assert.match(code, /^import \{ flushSync \} from "react-dom";$/m);
  assert.match(
    code,
    /^import \{ RegistrationSent \} from "\.\.\/\.\.\/src\/presentation\/registration-feedback\.tsx";$/m,
  );
  assert.match(
    code,
    /^import \{ register, resendConfirmation \} from "\.\/actions\.ts";$/m,
  );
  // DEV-001: the page also imports the sign-up form's fixed field names and
  // values from the registration boundary.
  assert.match(
    code,
    /import \{\n {2}AGREEMENT_FIELD,\n {2}AGREEMENT_VALUE,\n {2}INITIAL_REGISTRATION_STATE,\n {2}REGISTRATION_PATH_FIELD,\n\} from "\.\.\/\.\.\/src\/application\/client-registration\.ts";/,
  );
  assert.match(
    code,
    /useActionState\(\n {4}register,\n {4}INITIAL_REGISTRATION_STATE,\n {2}\);/,
  );
  // One semantic form submitted through the server action; nothing blocks
  // paste, autofill, or password managers, and no password is held.
  assert.equal(code.match(/<form\b[^>]*>/g).length, 1);
  // MVP-001 D-2: the one form also keeps the typed email address when React
  // resets it after a submission; neither password is named, so both are
  // cleared. That exact handler is the one reset handler admitted, and
  // everything below is still refused in the rest of the page. DEV-001: the
  // names and the acknowledgment are kept too (plain, non-secret fields).
  // DEV-001 release 4: and the chosen selection card. The one submit handler
  // only remembers the typed email address for the panel (pinned below); it
  // never prevents, blocks or changes the submission.
  const keptForm =
    '<form action={formAction} onSubmit={rememberEmail} onReset={keepEntries([ REGISTRATION_PATH_FIELD, "first_name", "last_name", "email", AGREEMENT_FIELD, ])} >';
  const flat = code.replace(/\s+/g, " ");
  assert.equal(flat.split(keptForm).length, 2);
  assert.equal(code.match(/\bonReset\b/g).length, 1);
  assert.equal(code.match(/\bonSubmit\b/g).length, 1);
  const remembered =
    '  const rememberEmail = (event: FormEvent<HTMLFormElement>) => {\n    const email = event.currentTarget.elements.namedItem("email");\n    setSubmittedEmail(\n      email instanceof HTMLInputElement ? email.value.trim() : null,\n    );\n    setEditing(false);\n  };\n';
  assert.equal(code.split(remembered).length, 2);
  assert.equal(code.match(/\brememberEmail\b/g).length, 2);
  assert.equal(code.match(/\bsubmittedEmail\b/g).length, 2);
  assert.equal(code.match(/\bsetSubmittedEmail\b/g).length, 2);
  assert.doesNotMatch(
    code,
    /namedItem\("(?:password|confirm_password)"\)|password[^\n]*\.value\b/,
  );
  assert.doesNotMatch(
    code,
    /\bmethod=|\bonPaste\b|\bonCopy\b|\bonCut\b|preventDefault|\bfetch\s*\(|localStorage|sessionStorage|document\.cookie|indexedDB|useEffect|\bdefaultValue\b|dangerouslySetInnerHTML|maxLength|minLength|pattern=/,
  );
  // DEV-001 release 4: the neutral answer replaces the form with the panel
  // (never while a new submission is pending), which receives the address
  // as typed, the chosen entry, the resend action and the way back to the
  // form; the form stays in the page, hidden, so its entries are kept. "Use
  // a different email" shows the form again and puts the cursor in the
  // email field.
  assert.match(
    code,
    /\n {2}const checkEmail = state\.status === "submitted" && !pending && !editing;\n/,
  );
  assert.ok(
    flat.includes(
      // DEV-001 pass 15c: and the checked booking continuation (client path
      // only), which the panel offers once the address is confirmed.
      '{checkEmail ? ( <RegistrationSent titleId="sign-up-check-email-title" email={submittedEmail} attorney={attorneyPath} continuation={selection} resend={resendConfirmation} onUseDifferentEmail={editAddress} /> ) : null} <div hidden={checkEmail}>',
    ),
  );
  assert.ok(
    flat.includes(
      '<Surface emphasis="raised" labelledBy={checkEmail ? "sign-up-check-email-title" : "sign-up-title"} >',
    ),
  );
  assert.equal(code.match(/<RegistrationSent\b/g).length, 1);
  assert.equal(code.match(/\bresendConfirmation\b/g).length, 2);
  assert.equal(code.match(/\bsetEditing\b/g).length, 3);
  assert.ok(
    code.includes(
      '  const editAddress = () => {\n    flushSync(() => setEditing(true));\n    const email = document.getElementById("sign-up-email");\n    if (email instanceof HTMLInputElement) {\n      email.focus();\n      email.select();\n    }\n  };\n',
    ),
  );
  // DEV-001 release 4: the only values written are the fixed ones: the
  // registration path hint and the acknowledgment's checked value. DEV-001
  // release 6 (pass 17c1) re-pin (the owner's directive of 2026-12-01: the
  // account type said clearly once, without the selection cards): the path
  // hint is one hidden field holding the form's own path ("client" or
  // "attorney", nothing else), named once by a pill with the switch to the
  // other path beside it; the switch chooses only fixed copy and the sign-in
  // link's continuation, and confers nothing.
  assert.deepEqual(
    [...code.matchAll(/\bvalue=(\{[^}]*\}|"[^"]*")/g)].map((m) => m[1]),
    ["{path}", "{AGREEMENT_VALUE}"],
  );
  assert.ok(
    flat.includes(
      '<input type="hidden" name={REGISTRATION_PATH_FIELD} value={path} />',
    ),
  );
  assert.ok(
    flat.includes(
      '<p className="rz-acct-type sm"> <span className={attorneyPath ? "pill info" : "pill muted"}> <i aria-hidden="true"></i> {attorneyPath ? "Attorney account" : "Client account"} </span> <Button variant="tertiary" onClick={() => setPath(attorneyPath ? "client" : "attorney")} > {attorneyPath ? "I need legal help instead" : "I\'m an attorney"} </Button> </p>',
    ),
  );
  assert.equal(code.match(/\bsetPath\(/g).length, 1);
  assert.equal(code.match(/type="radio"/g), null);
  assert.doesNotMatch(code, /rz-path|How will you use Rosuno/);
  // Labelled controls with the email, password, and confirm_password names,
  // matching autocomplete tokens, and the fixed policy hint.
  assert.match(
    code,
    /<TextField\n\s+id="sign-up-email"\n\s+name="email"\n\s+label="Email address"\n\s+type="email"\n\s+autoComplete="email"\n\s+autoCapitalize="none"\n\s+spellCheck=\{false\}\n\s+required\n\s+errors=\{fieldErrors\.email\}\n\s+\/>/,
  );
  // DEV-001 pass 7 (PASS6-SPEC §4 row 29): the show and hide control sits
  // beside the password's label (pinned below). DEV-001 release 6 (pass
  // 17c1) re-pin: one control shows or hides both passwords, and the policy
  // hint is shorter (the server's rule is unchanged).
  assert.match(
    code,
    /<TextField\n\s+id="sign-up-password"\n\s+name="password"\n\s+label="Password"\n\s+labelAside=\{\n[\s\S]*?\n\s+\}\n\s+type=\{passwordShown \? "text" : "password"\}\n\s+autoComplete="new-password"\n\s+autoCapitalize="none"\n\s+spellCheck=\{false\}\n\s+required\n\s+hint="At least 15 characters, no emoji\."\n\s+errors=\{fieldErrors\.password\}\n\s+\/>/,
  );
  assert.match(
    code,
    /<TextField\n\s+id="sign-up-confirm-password"\n\s+name="confirm_password"\n\s+label="Confirm password"\n\s+type=\{passwordShown \? "text" : "password"\}\n\s+autoComplete="new-password"\n\s+autoCapitalize="none"\n\s+spellCheck=\{false\}\n\s+required\n\s+errors=\{fieldErrors\.confirm_password\}\n\s+\/>/,
  );
  // DEV-001: the design's first and last names, side by side, each labelled
  // with its own autocomplete token and its own server message.
  assert.ok(
    flat.includes(
      '<Columns columns="2"> <TextField id="sign-up-first-name" name="first_name" label="First name" autoComplete="given-name" required errors={fieldErrors.first_name} /> <TextField id="sign-up-last-name" name="last_name" label="Last name" autoComplete="family-name" required errors={fieldErrors.last_name} /> </Columns>',
    ),
  );
  // DEV-001: the design's required acknowledgment: one checkbox with its one
  // fixed value, links to the Terms and the Privacy notice, and its server
  // message tied to it. DEV-001 release 6 (pass 17c1) re-pin (the owner's
  // directive: an unresolved counsel placeholder is not presented as
  // meaningful consent): the acknowledgment the server requires is kept as
  // it is checked, without the placeholder tag in its label; on Staging or
  // in development a marked environment note says the wording is a
  // placeholder pending counsel, and in any other environment nothing is
  // added.
  assert.ok(
    flat.includes(
      '<Choice type="checkbox" id="sign-up-agreement" name={AGREEMENT_FIELD} value={AGREEMENT_VALUE} required aria-invalid={agreementErrors.length > 0 ? true : undefined} aria-describedby={ agreementErrors.length > 0 ? "sign-up-agreement-errors" : undefined } label={ <> I agree to the{" "} <AppLink className="link sm" href="/terms"> Terms </AppLink>{" "} and{" "} <AppLink className="link sm" href="/privacy"> Privacy notice </AppLink> </> } />',
    ),
  );
  assert.ok(
    flat.includes(
      '{environmentNote ? ( <p className="rz-envnote xs"> <span className="rz-envnote__tag">Staging</span> The final Terms and Privacy notice wording is pending counsel; this environment shows placeholder text. </p> ) : null}',
    ),
  );
  assert.doesNotMatch(code, /final text pending counsel|className="ph"/);
  // DEV-001 release 6 (pass 17a) re-pin above: the two links are the
  // interface's first-party link (the same fixed pages).
  assert.ok(
    flat.includes(
      '{agreementErrors.length > 0 ? ( <ul className="rz-errors" id="sign-up-agreement-errors"> {agreementErrors.map((message) => ( <li className="err" key={message}> <Icon name="error" /> <span>{message}</span> </li> ))} </ul> ) : null}',
    ),
  );
  assert.match(
    code,
    /\n {2}const agreementErrors = fieldErrors\[AGREEMENT_FIELD\] \?\? \[\];\n/,
  );
  // Each show and hide control is a native button (the design system's
  // default type), pointed at its own field, so it is keyboard-operable and
  // never submits the form. DEV-001 pass 7 (PASS6-SPEC §4 row 29;
  // Auth.dc.html): it sits beside its field's label as the label's aside, a
  // toggle with a fixed accessible name whose pressed state says whether the
  // password is shown; its visible text is the design's Show or Hide.
  // DEV-001 release 6 (pass 17c1) re-pin: the one toggle points at both
  // fields.
  assert.match(
    code,
    /labelAside=\{\n\s+<Button\n\s+variant="tertiary"\n\s+aria-controls="sign-up-password sign-up-confirm-password"\n\s+aria-label="Show passwords"\n\s+aria-pressed=\{passwordShown\}\n\s+onClick=\{\(\) => setPasswordShown\(!passwordShown\)\}\n\s+>\n\s+\{passwordShown \? "Hide" : "Show"\}\n\s+<\/Button>\n\s+\}/,
  );
  assert.equal(code.match(/\blabelAside=/g).length, 1);
  assert.doesNotMatch(code, /confirmationShown/);
  assert.equal(code.match(/\btype="button"/g), null);
  // DEV-001 release 6 (pass 17a) re-pin: the show and hide toggle stays a
  // Button; the submit is the shared submit button. DEV-001 release 6 (pass
  // 17c1) re-pin: the one toggle and the account type's switch.
  assert.equal(code.match(/<Button\b/g).length, 2);
  assert.equal(code.match(/<SubmitButton\b/g).length, 1);
  // DEV-001 pass 7 (row 29): the design's full-width account button.
  // DEV-001 release 4: while the action runs it says so and is busy.
  assert.ok(
    flat.includes(
      '<SubmitButton variant="primary" disabled={pending} aria-busy={pending ? true : undefined} block > {pending ? "Creating your account…" : "Create account"} </SubmitButton>',
    ),
  );
  // State is read only to choose a fixed message or present fixed field
  // messages.
  assert.deepEqual(
    [...new Set([...code.matchAll(/\bstate\.\w+/g)].map((match) => match[0]))],
    ["state.status", "state.fieldErrors"],
  );
  // DEV-001 release 4: the two fixed refusals; the neutral answer is the
  // panel pinned above.
  assert.equal(code.match(/<Alert\b/g).length, 2);
  assert.doesNotMatch(code, /Check your email|submitted" \?/);
  // DEV-001: two entries over the same form: the client entry by default and
  // the attorney entry for exactly path=attorney, the one query value read,
  // which only chooses the card selected first (the page keys the form on
  // it, so a new query starts afresh). The entry chooses only fixed copy, the
  // aside and the sign-in link's continuation; it confers nothing.
  // DEV-001 release 4 (pass 15c): the one other query value read,
  // continuation, is only ever the booking continuation the pure module
  // rebuilds from its checked parts (selectionContinuationOf), used on the
  // client path only; it is never posted (the values written stay the fixed
  // ones pinned above) and never stored.
  // DEV-001 release 6 (pass 17c1) re-pin: read by the server page (pinned
  // above); the form reads no query value.
  assert.match(
    code,
    /\n {2}const \[path, setPath\] = useState\(initialPath\);\n {2}const attorneyPath = path === "attorney";\n {2}const selection = attorneyPath \? null : continuation;\n/,
  );
  assert.equal(code.match(/\bquery\.continuation\b/g), null);
  assert.equal(code.match(/\bselection\b/g).length, 5);
  assert.equal(code.match(/searchParams/g), null);
  assert.doesNotMatch(code, /account_type|setAttorneyPath|FieldGroup/);
  assert.equal(code.match(/<Choice\b/g).length, 1);
  assert.equal(code.match(/<AuthFrame\b/g)?.length, 1);
  // DEV-001 release 6 (pass 17c1) re-pin: the card alone, without the
  // statements beside it.
  assert.ok(flat.includes("<AuthFrame aside={null}>"));
  // DEV-001 release 6 (pass 17c1) re-pin (the owner's directive: no
  // unnecessary introductory paragraphs): no eyebrow and no introduction;
  // the heading names the account (or the request); a booking continuation
  // says in one line that its choices are kept; one plain sign-in question.
  const attorneyCopy = [
    // DEV-001 pass 15c: with a booking continuation, the request's heading
    // and the statement that its choices are kept.
    // DEV-001 release 6 (pass 17c1) re-pin: the account type is said once,
    // by the line under the heading, so the attorney heading is the plain
    // one (the client's request heading unchanged).
    '{!attorneyPath && selection !== null ? "Create an account to send your request" : "Create your account"}',
    '{selection !== null ? ( <Text tone="muted"> Your attorney and consultation choices are kept. </Text> ) : null}',
    // DEV-001 pass 7 (row 29): the design's plain question with a text link
    // to sign in (the attorney entry continuing to its application).
    // DEV-001 pass 15c: the client's sign-in link keeps the checked booking
    // continuation (the plain sign-in page without one).
    '<Text tone="muted"> Already have an account?{" "} <TextLink href={ attorneyPath ? "/sign-in?continuation=%2Fattorney%2Fapply" : signInPathWith(selection) } > Sign in </TextLink> </Text>',
  ];
  for (const piece of attorneyCopy) {
    assert.equal(flat.split(piece).length, 2, piece);
  }
  assert.doesNotMatch(code, /<Eyebrow\b|Start with your Rosuno account/);
  assert.equal(code.match(/\battorneyPath\b/g).length, 9);
  assert.doesNotMatch(
    flat,
    /\b(?:created|sent|success|welcome|verified|signed in)\b/i,
  );
  // Every component comes from the design system; the native elements are
  // the form, the selection cards' fieldset, legend, labels, radios and
  // marks, the hidden wrapper of the form, and the acknowledgment's links,
  // placeholder and message list, and nothing is styled inline.
  const markup = code
    .replace("useState<string | null>(null)", "useState(null)")
    .replace("FormEvent<HTMLFormElement>", "FormEvent");
  const imported = source
    .match(
      /import \{([^}]+)\} from "\.\.\/\.\.\/src\/presentation\/design-system\.tsx";/,
    )[1]
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const used = [
    ...new Set([...markup.matchAll(/<([A-Z]\w*)/g)].map((match) => match[1])),
  ].sort();
  // DEV-001: the owner's UI/UX design frames the page in the shared auth
  // frame (public header, account card, plain statements); every other
  // component still comes from the design system, and the frame wraps
  // the page exactly once. DEV-001 release 4: and the page's own form
  // component and the registration feedback panel.
  // DEV-001 release 6 (pass 17c1) re-pin: the form itself is now this
  // module's export, used by the page (pinned above), not by itself.
  assert.deepEqual(used, [...imported, "AuthFrame", "RegistrationSent"].sort());
  // DEV-001 release 6 (pass 17a) re-pin: the acknowledgment's two links are
  // the design system's first-party link (AppLink, counted above among the
  // design-system components), so no native anchor is left.
  // DEV-001 release 6 (pass 17c1) re-pin: the account type's line and pill
  // (p, span, i), the hidden path field and the environment note (p, span)
  // in place of the selection cards and the placeholder tag.
  assert.deepEqual(
    [...new Set([...markup.matchAll(/<([a-z]\w*)/g)].map((match) => match[1]))],
    ["div", "p", "span", "i", "form", "input", "ul", "li"],
  );
  assert.deepEqual(
    [...new Set([...code.matchAll(/className="([^"]+)"/g)].map((m) => m[1]))],
    [
      "rz-acct-type sm",
      "link sm",
      "rz-errors",
      "err",
      "rz-envnote xs",
      "rz-envnote__tag",
    ],
  );
  assert.doesNotMatch(
    code,
    /\bstyle=|#[0-9a-f]{3,8}\b|rgb\(|hsl\(|\.css|<style\b|https?:/i,
  );
  // DEV-001: the shared auth frame is the public site frame, so the page
  // names no density of its own.
  assert.deepEqual(
    [...code.matchAll(/\bdensity="([^"]+)"/g)].map((match) => match[1]),
    [],
  );
  // DEV-001 pass 7 (row 29): the sign-in link is the fixed pair pinned
  // above; the header's logo returns home. DEV-001 release 4: the selection
  // cards replace the link to the other entry.
  assert.deepEqual(
    [...code.matchAll(/\bhref="([^"]+)"/g)].map((match) => match[1]),
    ["/terms", "/privacy"],
  );
  assert.deepEqual(
    [...flat.matchAll(/\bhref=\{([^}]+)\}/g)].map((match) => match[1].trim()),
    // DEV-001 pass 15c: the client's sign-in link keeps the checked booking
    // continuation (signInPathWith rebuilds it).
    [
      'attorneyPath ? "/sign-in?continuation=%2Fattorney%2Fapply" : signInPathWith(selection)',
    ],
  );
  assert.doesNotMatch(
    source,
    /\b(?:demo|fake|mock|sample|dummy|lorem|ipsum|todo|fixme)\b|@[a-z0-9-]+\.[a-z]{2,}|WCAG|certif/i,
  );
  // DEV-001: "attorney" appears only in the entry's own copy, the selection
  // card and the routing hint, all pinned above.
  let rest = flat;
  for (const piece of attorneyCopy) {
    rest = rest.replace(piece, "");
  }
  assert.doesNotMatch(
    rest
      .replace(
        "<AuthFrame aside={attorneyPath ? ATTORNEY_AUTH_ASIDE : undefined}>",
        "",
      )
      .replace(/import \{ ATTORNEY_AUTH_ASIDE, AuthFrame, \}/, "")
      .replace(
        'const queryPath = query.path === "attorney" ? "attorney" : "client";',
        "",
      )
      .replace(/initialPath: "client" \| "attorney"/, "")
      .replace('const attorneyPath = path === "attorney";', "")
      .replace(
        /value="attorney"|setPath\("attorney"\)|attorney=\{attorneyPath\}/g,
        "",
      )
      // DEV-001 release 6 (pass 17c1) re-pin: the account type's pill and
      // switch (pinned above) in place of the selection cards.
      .replace('"Attorney account"', "")
      .replace('"client" : "attorney"', "")
      .replace('"I\'m an attorney"', "")
      .replace(/\battorneyPath\b/g, ""),
    /attorney|lawyer|\bstaff\b|capabilit|eligib|jurisdiction|booking|payment|subject|\.signUp\b/i,
  );
  assert.doesNotMatch(
    code,
    /lawyer|\bstaff\b|capabilit|eligib|jurisdiction|booking|payment|subject|\.signUp\b/i,
  );
});

// P2-007 (Revision 5): the one permitted RPC in app/ and src/. It is a direct
// call of the fixed quota function on the privileged client that the narrow
// capability builds for itself, after the project binding and every opaque
// digest and maximum are validated, under the caller's abort signal; it
// returns only the function's answer. Any other mention of rpc, including a
// computed or destructured access, a dynamic target, or a call elsewhere,
// fails.
const QUOTA_DECISION_RPC = `export async function decideQuotaRpc(
  digests: QuotaDigests,
  maxima: QuotaMaxima,
  signal: AbortSignal,
  environment: RegistrationEnvironment = runtimeEnvironment(),
  create: ClientFactory = createClient,
): Promise<unknown> {
  const binding = readProjectBinding(environment);
  if (
    binding === null ||
    !isDigest(digests.ip) ||
    !isDigest(digests.identity) ||
    !isDigest(digests.global) ||
    !isMaximum(maxima.ipPerHour) ||
    !isMaximum(maxima.identityPerDay) ||
    !isMaximum(maxima.globalPerHour)
  ) {
    return undefined;
  }
  const admin = create(binding.url, binding.adminKey, clientOptions());
  const { data, error } = await admin
    .rpc("registration_quota_decide", {
      ip_digest: digests.ip,
      identity_digest: digests.identity,
      global_digest: digests.global,
      ip_max: maxima.ipPerHour,
      identity_max: maxima.identityPerDay,
      global_max: maxima.globalPerHour,
    })
    .abortSignal(signal);
  return error === null ? data : undefined;
}
`;

const PRIVILEGED_MODULE =
  "src/infrastructure/identity/registration-provisioning.ts";

// P3-003: the one other RPC in app/ or src/ is the database's own read-only
// verification-scope predicate, called with its exact arguments through the
// request's own unprivileged session in the staff adapter, never through a
// privileged client.
const STAFF_ADAPTER = "src/infrastructure/staff/staff-verification-adapter.ts";
const SCOPE_PREDICATE_RPC =
  'const { data, error } = await client.rpc(\n            "has_manage_attorney_verification_scope",\n            {\n              required_jurisdiction: jurisdictionId,\n              allow_any_jurisdiction: false,\n            },\n          );';

// P3-904: the professional writes and the P3-002 applicant creation are the
// database's own write functions, called through the request's own
// unprivileged session: one generic call helper in the shared request-client
// module (its type and its one call) and one fixed call in the P3-002
// adapter (its type and its one call). Neither module builds or receives a
// privileged client.
const REQUEST_WRITE_MODULE =
  "src/infrastructure/professional/professional-request-client.ts";
const APPLICANT_ADAPTER =
  "src/infrastructure/identity/attorney-application-provisioning.ts";
// P5-001: the client intake adapter calls the database's own client intake
// functions (two catalog reads and four writes), each exactly once, through
// the request's own unprivileged session; it builds or receives no
// privileged client. MVP-001 S3 part 2 adds exactly three more writes, each
// once and through the same session: the client's confirmation and
// rejection of a presented AI suggestion, and the post-submission change
// request.
const CLIENT_INTAKE_ADAPTER =
  "src/infrastructure/client/client-intake-adapter.ts";
const CLIENT_INTAKE_RPCS = Object.freeze([
  "client_intake_practice_areas",
  "client_intake_jurisdictions",
  "client_create_intake",
  "client_save_intake_revision",
  "client_submit_intake",
  "client_close_intake",
  "client_confirm_ai_suggestion",
  "client_reject_ai_suggestion",
  "client_request_intake_change",
]);
// MVP-001 S1: the staff configuration adapter calls the database's own
// has_staff_capability predicate, the PS-A2 environment accessor, and the
// eighteen operation-specific staff configuration functions, each exactly
// once and each as a literal call through the request's own unprivileged
// session; it builds or receives no privileged client.
const CONFIGURATION_ADAPTER =
  "src/infrastructure/staff/staff-configuration-adapter.ts";
const CONFIGURATION_RPCS = Object.freeze([
  // DEV-001 performance pass (20261226010000): the batched capability
  // questions of one render.
  "staff_capability_answers",
  "staff_create_policy_version",
  "staff_revise_policy_draft",
  "staff_transition_policy_version",
  "staff_end_policy_version",
  "staff_add_policy_authority_reference",
  "staff_decide_policy_authority_reference",
  "staff_create_jurisdiction",
  "staff_change_jurisdiction_lifecycle",
  "staff_create_service_area",
  "staff_create_practice_area",
  "staff_set_practice_area_active",
  "staff_define_launch_gate",
  "staff_record_launch_gate_evaluation",
  "staff_grant_launch_authorization",
  "staff_revoke_launch_authorization",
  "staff_grant_capability",
  "staff_revoke_capability",
  "staff_publish_intake_question_set",
  // MVP-001 S2: the two audited staff operational job functions.
  "staff_retry_job",
  "staff_cancel_job",
  // MVP-001 S3 part 2: the audited jurisdiction assessment review and its two
  // read functions.
  "staff_review_jurisdiction_assessment",
  "staff_jurisdiction_review_intakes",
  "staff_jurisdiction_review_assessments",
  // MVP-001 S11 D2: the read of a jurisdiction's Regulatory Modes.
  "staff_jurisdiction_regulatory_modes",
  // DEV-001 release 6 staging fixes (H1, 20261220020000): the same read for
  // many jurisdictions at once.
  "staff_jurisdictions_regulatory_modes",
  // DEV-001 (20261201010000): the staff member identity read of the
  // capability administration pages.
  "staff_member_identities",
  // DEV-001 pass 6: the pass 5 subcategory catalogue functions, on the
  // practice-area catalog page.
  "staff_create_practice_area_subcategory",
  "staff_change_practice_area_subcategory",
  // DEV-001 pass 7: a practice area's home page copy, on the same page.
  "staff_set_practice_area_presentation",
  // DEV-001 release 6 (pass 17c1; 20261213020000): the credential option
  // lists' read and commands, on the jurisdictions page.
  "staff_credential_type_options",
  "staff_create_credential_type_option",
  "staff_change_credential_type_option",
  "staff_move_credential_type_option",
  "has_staff_capability",
]);
// MVP-001 S2: the privileged module's only other calls are the three fixed
// operational job worker functions, each exactly once, as a literal call on
// its own privileged worker client, with exactly its named arguments and a
// deadline; no other file names them.
// DEV-001 pass 5: and the fourth, the scoped claim of one matter
// (job_claim_for_matter), on the same terms.
const JOB_WORKER_RPCS = Object.freeze({
  job_claim:
    'await admin\n          .rpc("job_claim", {\n            p_worker: workerId,\n            p_lease_seconds: leaseSeconds,\n            p_limit: limit,\n          })\n          .abortSignal(AbortSignal.timeout(JOB_CALL_DEADLINE_MS));',
  job_claim_for_matter:
    'await admin\n          .rpc("job_claim_for_matter", {\n            p_worker: workerId,\n            p_lease_seconds: leaseSeconds,\n            p_limit: limit,\n            p_scope_type: scope.kind,\n            p_scope_id: scope.id,\n          })\n          .abortSignal(AbortSignal.timeout(JOB_CALL_DEADLINE_MS));',
  // DEV-001 release 6 staging fixes (M3, 20261220040000): the scoped claim
  // of one matter's jobs of one type, on the same terms.
  job_claim_for_matter_of_type:
    'await admin\n            .rpc("job_claim_for_matter_of_type", {\n              p_worker: workerId,\n              p_lease_seconds: leaseSeconds,\n              p_limit: limit,\n              p_scope_type: scope.kind,\n              p_scope_id: scope.id,\n              p_job_type: jobType,\n            })\n            .abortSignal(AbortSignal.timeout(JOB_CALL_DEADLINE_MS));',
  job_complete:
    'await admin\n          .rpc("job_complete", {\n            p_job_id: jobId,\n            p_worker: workerId,\n          })\n          .abortSignal(AbortSignal.timeout(JOB_CALL_DEADLINE_MS));',
  job_fail:
    'await admin\n          .rpc("job_fail", {\n            p_job_id: jobId,\n            p_worker: workerId,\n            p_error_code: errorCode,\n            p_error_message: errorMessage,\n          })\n          .abortSignal(AbortSignal.timeout(JOB_CALL_DEADLINE_MS));',
});
// MVP-001 S2 (PS-A4): the privileged module's only further calls are the
// four fixed authentication-abuse decision functions, each exactly once, as a
// literal call on its own privileged client, with exactly its named arguments
// and a deadline; no other file names them.
const AUTHENTICATION_ABUSE_RPCS = Object.freeze({
  authentication_abuse_reserve:
    'await admin\n          .rpc("authentication_abuse_reserve", {\n            p_purpose: purpose,\n            p_identity_digest: digests.identity,\n            p_identity_max: limits.identityMax,\n            p_identity_window_seconds: limits.identityWindowSeconds,\n            p_global_digest: digests.global,\n            p_global_max: limits.globalMax,\n            p_global_window_seconds: limits.globalWindowSeconds,\n          })\n          .abortSignal(AbortSignal.timeout(ABUSE_CALL_DEADLINE_MS));',
  authentication_abuse_record_failure:
    'await admin\n          .rpc("authentication_abuse_record_failure", {\n            p_identity_digest: digests.identity,\n            p_identity_window_seconds: limits.identityWindowSeconds,\n            p_global_digest: digests.global,\n            p_global_window_seconds: limits.globalWindowSeconds,\n            p_suspicious_threshold: threshold,\n          })\n          .abortSignal(AbortSignal.timeout(ABUSE_CALL_DEADLINE_MS));',
  authentication_abuse_record_success:
    'await admin\n          .rpc("authentication_abuse_record_success", {\n            p_identity_digest: identityDigest,\n            p_identity_window_seconds: identityWindowSeconds,\n            p_suspicious_threshold: threshold,\n            p_auth_user_id: accountId,\n          })\n          .abortSignal(AbortSignal.timeout(ABUSE_CALL_DEADLINE_MS));',
  authentication_abuse_report_unavailable:
    'await admin\n          .rpc("authentication_abuse_report_unavailable", {\n            p_purpose: purpose,\n            p_failure_kind: failure,\n          })\n          .abortSignal(AbortSignal.timeout(ABUSE_CALL_DEADLINE_MS));',
});
// MVP-001 S3 part 2 (PS section 13): the privileged module's only further
// call is the one fixed AI suggestion recording function, exactly once, as a
// literal call on its own privileged client, with exactly its named
// arguments and a deadline; no other file names it, so no request-scoped or
// browser path can record a suggestion.
// MVP-001 S7: the privileged module's only further calls are the three fixed
// payment recording functions (the job context, a provider call's result,
// and one provider event), each exactly once, as a literal call on its own
// privileged client, with exactly its named arguments and a deadline; no
// other file names them, so no request-scoped or browser path can record a
// provider observation.
const PAYMENT_RECORDING_RPCS = Object.freeze({
  // DEV-001 (saved card at booking): the one read-only call naming the
  // provider customer a hosted payment page offers saved cards for.
  payment_checkout_customer:
    'await admin\n          .rpc("payment_checkout_customer", { p_job_id: jobId })\n          .abortSignal(AbortSignal.timeout(PAYMENT_CALL_DEADLINE_MS));',
  payment_job_context:
    'await admin\n          .rpc("payment_job_context", { p_job_id: jobId })\n          .abortSignal(AbortSignal.timeout(PAYMENT_CALL_DEADLINE_MS));',
  payment_record_operation:
    'await admin\n          .rpc("payment_record_operation", {\n            p_job_id: jobId,\n            p_observation: observation,\n          })\n          .abortSignal(AbortSignal.timeout(PAYMENT_CALL_DEADLINE_MS));',
  payment_record_provider_event:
    'await admin\n          .rpc("payment_record_provider_event", {\n            p_provider_code: event.providerCode,\n            p_event_reference: event.eventReference,\n            p_event_type: event.eventType,\n            p_occurred_at: event.occurredAt,\n            p_payload_digest: event.payloadDigest,\n            p_observation: event.observation,\n          })\n          .abortSignal(AbortSignal.timeout(PAYMENT_CALL_DEADLINE_MS));',
});
// MVP-001 S9: the media recording port's three fixed calls, as the payment
// recording port's.
const MEDIA_RECORDING_RPCS = Object.freeze({
  media_job_context:
    'await admin\n          .rpc("media_job_context", { p_job_id: jobId })\n          .abortSignal(AbortSignal.timeout(MEDIA_CALL_DEADLINE_MS));',
  media_record_operation:
    'await admin\n          .rpc("media_record_operation", {\n            p_job_id: jobId,\n            p_provider_code: providerCode,\n            p_observation: observation,\n          })\n          .abortSignal(AbortSignal.timeout(MEDIA_CALL_DEADLINE_MS));',
  media_record_provider_event:
    'await admin\n          .rpc("media_record_provider_event", {\n            p_provider_code: event.providerCode,\n            p_event_reference: event.eventReference,\n            p_event_type: event.eventType,\n            p_occurred_at: event.occurredAt,\n            p_payload_digest: event.payloadDigest,\n            p_observation: event.observation,\n          })\n          .abortSignal(AbortSignal.timeout(MEDIA_CALL_DEADLINE_MS));',
});
// MVP-001 S10: the notification recording port's three fixed calls, as the
// payment and media recording ports'.
const NOTIFICATION_RECORDING_RPCS = Object.freeze({
  notification_job_context:
    'await admin\n          .rpc("notification_job_context", { p_job_id: jobId })\n          .abortSignal(AbortSignal.timeout(NOTIFICATION_CALL_DEADLINE_MS));',
  // DEV-001 release 6 staging fixes (F18): a confirmed refund's email
  // details, read at send time like the address // DEV-001
  notification_refund_email:
    'await admin\n          .rpc("notification_refund_email", { p_job_id: jobId })\n          .abortSignal(AbortSignal.timeout(NOTIFICATION_CALL_DEADLINE_MS));',
  // DEV-001 release 6 staging fixes (final retest L5): an expired Request's
  // email details (sent to the attorney or not, payment authorized or not),
  // read at send time the same way // DEV-001
  notification_request_expired_email:
    'await admin\n          .rpc("notification_request_expired_email", { p_job_id: jobId })\n          .abortSignal(AbortSignal.timeout(NOTIFICATION_CALL_DEADLINE_MS));',
  // DEV-001 release 6 staging fixes (P4): a consultation reminder's lead time
  // and consultation page, read at send time the same way // DEV-001
  notification_reminder_email:
    'await admin\n          .rpc("notification_reminder_email", { p_job_id: jobId })\n          .abortSignal(AbortSignal.timeout(NOTIFICATION_CALL_DEADLINE_MS));',
  notification_record_attempt:
    'await admin\n          .rpc("notification_record_attempt", {\n            p_job_id: jobId,\n            p_provider_code: providerCode,\n            p_result: attempt.result,\n            p_provider_reference:\n              attempt.result === "accepted" ? attempt.reference : null,\n            p_failure_code:\n              attempt.result === "accepted" ? null : attempt.failureCode,\n          })\n          .abortSignal(AbortSignal.timeout(NOTIFICATION_CALL_DEADLINE_MS));',
  notification_record_provider_event:
    'await admin\n          .rpc("notification_record_provider_event", {\n            p_provider_code: event.providerCode,\n            p_event_reference: event.eventReference,\n            p_event_type: event.eventType,\n            p_occurred_at: event.occurredAt,\n            p_payload_digest: event.payloadDigest,\n            p_observation: event.observation,\n          })\n          .abortSignal(AbortSignal.timeout(NOTIFICATION_CALL_DEADLINE_MS));',
});
const AI_SUGGESTION_RPCS = Object.freeze({
  ai_record_intake_suggestion:
    'await admin\n          .rpc("ai_record_intake_suggestion", {\n            p_user_id: input.userId,\n            p_intake_id: input.intakeId,\n            p_revision_number: input.revisionNumber,\n            p_suggestion_type: input.type,\n            p_suggestion_value: input.value,\n            p_model_reference: input.modelReference,\n            p_generated_at: input.generatedAt,\n          })\n          .abortSignal(AbortSignal.timeout(AI_RECORD_DEADLINE_MS));',
});
// The reviewed Staging access gate design (P2-925, DEV-001): the privileged
// module's one further call is the PS-A2 API accessor, with no argument, as a
// literal call on its own privileged client under a deadline. The accessor
// is not unique to this module (the request-scoped adapters call it through
// the request's own session, pinned below), so it is pinned by its exact
// call text here.
const DEPLOYMENT_IDENTITY_RPC =
  'await admin\n            .rpc("deployment_environment_identity")\n            .abortSignal(AbortSignal.timeout(IDENTITY_CALL_DEADLINE_MS))';
// MVP-001 S3: the protected resource adapter calls the database's own five
// resource functions (voice memo and verification artifact start,
// completion, abandonment, and access authorization), each exactly once and
// each as a literal call through the request's own unprivileged session; it
// builds or receives no privileged client and never names the credential.
const PROTECTED_RESOURCE_ADAPTER =
  "src/infrastructure/resources/protected-resource-adapter.ts";
const PROTECTED_RESOURCE_RPCS = Object.freeze([
  "resource_begin_voice_memo",
  "resource_begin_verification_artifact",
  "resource_finalize_upload",
  "resource_abandon_upload",
  "resource_authorize_access",
]);
// MVP-001 S4: the attorney schedule adapter calls the database's own nine
// schedule functions (the calendar and Instant status reads, the rule and
// Blackout changes, the Instant switch, the session observation and the
// sign-out step), each exactly once and each as a literal call through the
// request's own unprivileged session; it builds or receives no privileged
// client, and no other file names any of them.
const SCHEDULE_ADAPTER =
  "src/infrastructure/scheduling/attorney-schedule-adapter.ts";
const SCHEDULE_RPCS = Object.freeze([
  "attorney_schedule_calendar",
  "attorney_instant_status",
  "attorney_create_availability_rule",
  "attorney_deactivate_availability_rule",
  "attorney_create_blackout",
  "attorney_remove_blackout",
  "attorney_set_instant_intent",
  "scheduling_touch_session",
  "scheduling_end_session",
  // DEV-001 release 6 staging fixes (F6): the attorney's own preferred time
  // zone, read and recorded through the schedule adapter only.
  "attorney_time_zone",
  "attorney_set_time_zone",
  // DEV-001 release 6 staging fixes (P4): the attorney's own booking settings
  // and response hours, read and recorded through the schedule adapter only.
  "attorney_scheduling_settings",
  "attorney_scheduling_policy",
  "attorney_set_scheduling_settings",
  "attorney_confirm_response_hours",
  // DEV-001 release 6 staging fixes (P4, F12): the availability publish set
  // and its preview, through the schedule adapter only.
  "attorney_availability_impacts",
  "attorney_publish_availability_set",
]);
// MVP-001 S5: the discovery adapter calls the database's own three public
// discovery reads, the client's attempt list, the referral function and the
// PS-A2 environment accessor (checked before a selection), each exactly once
// and each as a literal call through the request's own unprivileged session;
// it builds or receives no privileged client, and no other file names any of
// the five S5 functions.
const DISCOVERY_ADAPTER = "src/infrastructure/discovery/discovery-adapter.ts";
const DISCOVERY_RPCS = Object.freeze([
  "public_discovery_filters",
  // DEV-001 pass 6: the directory and the referral are called through their
  // refinement functions (public_attorney_directory and referral_create are
  // now their exact wrappers, which no app file calls).
  "public_attorney_directory_filtered",
  "public_attorney_profile",
  "client_referrals",
  "referral_create_filtered",
  // MVP-001 S6 PS-A3: the public offer read, called the same way.
  "public_attorney_offers",
  // DEV-001 pass 5: the public practice-area read, called the same way.
  "public_attorney_practice_areas",
  // DEV-001 pass 6: the directory menus' choices and the cards' facts.
  "public_discovery_offer_options",
  "public_directory_card_details",
  // DEV-001 pass 7: the practice areas' home page copy (PASS6-SPEC §1.3).
  "public_practice_area_presentations",
  // DEV-001 release 6 (pass 17b) re-pin: the cards' ratings and the booking
  // panel's start times (also the Review's, through this adapter's port).
  "public_directory_card_ratings",
  "public_attorney_booking_starts",
  // DEV-001 release 6 staging fixes (D-B): which of the client's own open
  // legal matters an attorney can be booked for.
  "client_booking_matter_matches",
  // DEV-001 release 6 staging fixes (P4): the booking panel's Talk Now
  // lengths and the jurisdiction's hold period (anon, durations only).
  "public_attorney_talk_now_lengths",
  "public_jurisdiction_hold_period",
]);
// MVP-001 S6: the consultation request adapter calls the database's own six
// request reads (review, options, slot starts, quote preview, the client's
// Request and the Intake's Requests), the two request functions (creation
// and withdrawal) and the PS-A2 environment accessor (checked before a
// write), each exactly once and each as a literal call through the request's
// own unprivileged session; it builds or receives no privileged client, and
// no other file names any of the eight S6 functions.
const REQUEST_ADAPTER =
  "src/infrastructure/requests/consultation-request-adapter.ts";
const REQUEST_RPCS = Object.freeze([
  "client_request_review",
  "request_options",
  // DEV-001 release 6 (pass 17b) re-pin: the Review no longer reads
  // request_slot_starts (hosted E2E r119 D1); it reads the caller's own
  // Referral's attorney and jurisdiction.
  "client_referral_booking",
  "request_quote_preview",
  "client_request",
  "client_intake_requests",
  "request_create",
  "request_withdraw",
  // MVP-001 S8: the client's own decision read, called the same way.
  "client_request_decision",
  // DEV-001 pass 3 (20261202020000, C-REQ-3): the client's own legal matter,
  // called the same way.
  "client_referral_matter", // DEV-001 release 6 pass 18b (20261215010000): the response window of the
  // client's own Referral, called the same way.
  "client_referral_response_window",
  // DEV-001 release 6 staging fixes (P4, 20261221050000): the Review's Model
  // S deadline preview and the unpaid Request's response preview, called the
  // same way.
  "client_referral_deadline_preview",
  "client_request_response_preview",
  // DEV-001 release 6 staging fixes (P4 4.6, 20261221020000): the zone of
  // the attorney of the client's own Request or Referral, called the same
  // way.
  "client_counterpart_time_zone",
  // DEV-001 release 6 staging fixes (P4 completion, 20261221080000): why the
  // client's own Request was not sent, called the same way.
  "client_request_not_sent_reason",
]);
// MVP-001 S6 PS-A3: the consultation offer adapter calls the database's own
// two offer reads (the attorney's options and offer list), the two offer
// functions (setting a price and withdrawing an offer) and the PS-A2
// environment accessor (checked before a change), each exactly once and each
// as a literal call through the request's own unprivileged session; it
// builds or receives no privileged client, and no other file names any of
// the four offer functions.
const OFFER_ADAPTER = "src/infrastructure/offers/consultation-offer-adapter.ts";
const OFFER_RPCS = Object.freeze([
  "attorney_consultation_offer_options",
  "attorney_consultation_offers",
  "attorney_set_consultation_offer",
  "attorney_withdraw_consultation_offer",
]);
// MVP-001 S7: the payment adapter calls the database's own client payment
// reads and authorization, the attorney's earnings read, and the finance
// staff reads and changes, and the PS-A2 environment accessor (checked before
// an attempt or a refund), each exactly once and each as a literal call
// through the request's own unprivileged session; it builds or receives no
// privileged client, and no other file names any of the fourteen functions.
// MVP-001 S8: the attorney request adapter calls the database's own two
// attorney request reads (the queue and one Request), the two decision
// functions (accepting and declining) and the PS-A2 environment accessor
// (checked before a decision), each exactly once and each as a literal call
// through the request's own unprivileged session; it builds or receives no
// privileged client, and no other file names any of the four functions.
const ATTORNEY_REQUEST_ADAPTER =
  "src/infrastructure/requests/attorney-request-adapter.ts";
const ATTORNEY_REQUEST_RPCS = Object.freeze([
  "attorney_requests",
  "attorney_request",
  "attorney_accept_request",
  "attorney_decline_request",
  // DEV-001 pass 9 (20261207010000): the attorney's resolved Requests.
  "attorney_requests_resolved",
  // DEV-001 release 6 staging fixes (P4 4.6, 20261221020000): the zone of
  // the client of a Request offered to the attorney.
  "attorney_counterpart_time_zone",
  // DEV-001 performance pass (20261226010000): the attorney's workspace
  // stamp, read by the presence poll.
  "attorney_workspace_stamp",
]);
// MVP-001 S9: the consultation adapter calls the database's own three
// Consultation reads (the client's, the attorney's and the attorney's list),
// media access, the attorney's start and end, and the PS-A2 environment
// accessor (checked before an action), each exactly once and each as a
// literal call through the request's own unprivileged session; it builds or
// receives no privileged client, and no other file names any of the six
// functions.
const CONSULTATION_ADAPTER =
  "src/infrastructure/consultations/consultation-adapter.ts";
const CONSULTATION_RPCS = Object.freeze([
  "client_consultation",
  "attorney_consultation",
  "attorney_consultations",
  "consultation_media_access",
  "consultation_start",
  "consultation_end",
]);
// MVP-001 S10: the communication adapter calls the database's own three
// Consultation communication reads (the thread, the messaging status and the
// document list), the three communication functions (sending a Message,
// starting a document upload, revoking a grant), the notification center read
// and acknowledgement, and the PS-A2 environment accessor (checked before a
// change), each exactly once and each as a literal call through the request's
// own unprivileged session; it builds or receives no privileged client, and no
// other file names any of the eight functions. MVP-001 S10 (PS-A5): and the
// three versioning functions (a document's version history read, starting and
// completing a replacement), under the same rule.
const COMMUNICATION_ADAPTER =
  "src/infrastructure/communications/communication-adapter.ts";
const COMMUNICATION_RPCS = Object.freeze([
  "consultation_messages",
  "consultation_messaging",
  "consultation_documents",
  "message_send",
  "document_begin_upload",
  "document_revoke_sharing",
  "notification_center",
  "notification_acknowledge",
  "document_versions",
  "document_begin_replacement",
  "document_finalize_replacement",
  // DEV-001 pass 8 (20261206020000): the notification bell's unread count
  // and marking the shown ones read.
  "notification_unread_count",
  "notification_mark_read",
]);
// MVP-001 S11: the completion adapter calls the database's own participant
// cancellation and early completion, the client's Consultation list, the
// staff consultation operations (the stale queue, one Consultation, outcome
// recording and one family's review items), the review functions (the
// client's and the attorney's reads, the moderation queue, the public read,
// submission and moderation), the complaint functions (the complainant's
// list, the staff queue and case, intake, the case steps, classification and
// resolution), the Legal Hold functions (the list, placing and releasing) and
// the PS-A2 environment accessor (checked before a change), each exactly once
// and each as a literal call through the request's own unprivileged session;
// it builds or receives no privileged client, and no other file names any of
// the twenty-three functions.
const COMPLETION_ADAPTER =
  "src/infrastructure/consultations/completion-adapter.ts";
const COMPLETION_RPCS = Object.freeze([
  "client_consultations",
  "consultation_cancel",
  "consultation_end_early",
  "staff_stale_consultations",
  "staff_consultation",
  "staff_review_exceptions",
  "staff_record_consultation_outcome",
  "client_reviews",
  "attorney_reviews",
  "staff_review_queue",
  "public_attorney_reviews",
  "review_submit",
  "staff_moderate_review",
  "complaint_cases_mine",
  "staff_complaint_queue",
  "staff_complaint_case",
  "complaint_open",
  "staff_update_complaint",
  "staff_classify_complaint",
  "staff_resolve_complaint",
  "staff_legal_holds",
  "staff_place_legal_hold",
  "staff_release_legal_hold",
  // DEV-001 (20261129010000): the attorney name and practice area on the
  // client's own consultations.
  "client_consultation_parties",
  // DEV-001 pass 11 (20261208020000): one state group's Consultations for
  // operations staff (the Closed tab).
  "staff_consultations",
]);
// MVP-001 S11 pass 2: the staff operations adapter calls the database's own
// audit reads, the counts-only operations summary, the referral reads, the
// financial activity summary, the jurisdiction names, the client
// administration reads and account-state command, the attorney profile read
// and lifecycle command, the compliance reads and the PS-A2 environment
// accessor (checked before a change), each exactly once and each as a
// literal call through the request's own unprivileged session; it builds or
// receives no privileged client, and no other file names any of the fifteen
// functions.
const OPERATIONS_ADAPTER = "src/infrastructure/staff/operations-adapter.ts";
const OPERATIONS_RPCS = Object.freeze([
  "staff_jurisdiction_names",
  "staff_audit_events",
  "staff_audit_event",
  "staff_operations_summary",
  "staff_referrals",
  "staff_referral_counts",
  "staff_finance_summary",
  "staff_clients",
  "staff_client",
  "staff_change_client_account",
  "staff_attorney_profile",
  "staff_change_attorney_lifecycle",
  "staff_compliance_summary",
  "staff_compliance_records",
  "staff_policy_changes",
  // DEV-001 pass 11 (20261208020000): the Requests awaiting the attorney's
  // response for referral operations staff.
  "staff_open_requests",
  // DEV-001 release 6 staging fixes (20261220060000; the owner's decision of
  // 2026-12-07): the staff directory searches over the whole lists.
  "staff_clients_search",
  "staff_profile_stage_search",
  // DEV-001 (20261228020000): marketplace analytics counts for operations staff.
  "staff_marketplace_analytics",
  // DEV-001 (20261229030000): business analytics for operations staff.
  "staff_business_analytics",
]);
// MVP-001 S11 pass 2B: the participant workspace adapter calls the
// database's own six workspace reads (the client's payment history and
// account overview, the participants' Message threads, the attorney's ended
// Consultations, documents and compliance records), each exactly once and
// each as a literal call through the request's own unprivileged session; it
// builds or receives no privileged client, writes nothing, and no other file
// names any of the six functions.
const WORKSPACE_ADAPTER = "src/infrastructure/workspaces/workspace-adapter.ts";
const WORKSPACE_RPCS = Object.freeze([
  "client_payments",
  "client_account_overview",
  "consultation_threads",
  "attorney_consultation_history",
  "attorney_documents",
  "attorney_compliance_records",
  // DEV-001 (20261129010000): the client's own requests and the attorney's
  // own activity counts.
  "client_requests",
  "attorney_activity_counts",
  // DEV-001 pass 8 (20261206010000): the client's accepted Talk Now
  // consultation.
  "client_talk_now_consultation",
  // DEV-001 pass 9 (20261207020000): the client's documents across their
  // Consultations.
  "client_documents",
]);
// MVP-001 S11 PS-A6: the privacy and security actions adapter calls the six
// break-glass and seven data request functions, each as a literal call
// through the request's own unprivileged session; it builds or receives no
// privileged client, and no other file names any of the thirteen functions.
const PRIVACY_ADAPTER = "src/infrastructure/privacy/privacy-adapter.ts";
const PRIVACY_RPCS = Object.freeze([
  "staff_break_glass_grants_mine",
  "staff_break_glass_queue",
  "staff_break_glass_consultation",
  "staff_request_break_glass",
  "staff_approve_break_glass",
  "staff_revoke_break_glass",
  "client_data_requests",
  "staff_data_request_queue",
  "staff_data_request",
  "client_submit_data_request",
  "client_withdraw_data_request",
  "staff_assign_data_request",
  "staff_decide_data_request",
]);
// DEV-001: website & appearance studio: the appearance adapter calls the two
// public appearance reads and the twelve staff appearance functions, each as
// a literal call through the request's own unprivileged session; it builds or
// receives no privileged client, and no other file names any of the fourteen
// functions.
const APPEARANCE_ADAPTER =
  "src/infrastructure/appearance/appearance-adapter.ts";
// DEV-001 pass 5: the practice-area adapters call the attorney's practice-area
// functions and standing read, and the staff queue, review read and review
// function, each exactly once as a literal call through the request's own
// unprivileged session; they build or receive no privileged client, and no
// other file names any of these functions.
const PRACTICE_AREA_ADAPTER =
  "src/infrastructure/professional/practice-area-adapter.ts";
const PRACTICE_AREA_RPCS = Object.freeze([
  "attorney_practice_area_standing",
  "attorney_save_practice_area_request",
  "attorney_submit_practice_area_request",
  "attorney_withdraw_practice_area_request",
  "attorney_set_practice_subcategory",
  // DEV-001 pass 6: a request's supporting documents (start and detach).
  "resource_begin_practice_area_document",
  "attorney_detach_practice_area_document",
]);
const STAFF_PRACTICE_AREA_ADAPTER =
  "src/infrastructure/staff/staff-practice-area-adapter.ts";
const STAFF_PRACTICE_AREA_RPCS = Object.freeze([
  "staff_practice_area_queue",
  "staff_practice_area_review",
  "staff_review_practice_area",
]);
// DEV-001 pass 6 (PASS6-SPEC §3.4): the staff dashboard adapter calls the
// three dashboard reads, each exactly once as a literal call through the
// request's own unprivileged session (the jurisdictions' names come through
// the operations adapter's own read); no other file names them.
const STAFF_DASHBOARD_ADAPTER =
  "src/infrastructure/staff/staff-dashboard-adapter.ts";
const STAFF_DASHBOARD_RPCS = Object.freeze([
  "staff_queue_counts",
  "staff_dashboard_schedule",
  "staff_marketplace_counts",
]);
// DEV-001 pass 5 (Feature 4): the attorney photo adapter calls the
// attorney's photo functions, the staff photo read and decision, and the two
// public photo reads, each exactly once as a literal call through the
// request's own unprivileged session; it builds or receives no privileged
// client, and no other file names any of these functions.
const ATTORNEY_PHOTO_ADAPTER =
  "src/infrastructure/professional/attorney-photo-adapter.ts";
const ATTORNEY_PHOTO_RPCS = Object.freeze([
  "attorney_profile_photo_requirements",
  "attorney_profile_photo_status",
  "attorney_profile_photo_content",
  "public_attorney_photo_digests",
  "staff_attorney_profile_photo",
  "attorney_save_profile_photo",
  "attorney_remove_profile_photo",
  "staff_decide_profile_photo",
]);
// DEV-001 pass 11 (20261208030000, PASS3 A-APP-5): the attorney
// professional adapter's one database read, the caller's own application
// history, exactly once as a literal call through the request's own
// unprivileged session; its writes stay with the shared request-client
// module, and no other file names the function. DEV-001 release 4
// (20261209010000): and its second read, the caller's own listing
// readiness, exactly so.
const ATTORNEY_PROFESSIONAL_ADAPTER =
  "src/infrastructure/professional/attorney-professional-adapter.ts";
const ATTORNEY_PROFESSIONAL_RPCS = Object.freeze([
  "attorney_application_history",
  "attorney_listing_readiness",
  // DEV-001 release 6 (pass 17c1; 20261213020000): the active options of one
  // credential list (the database derives the caller).
  "credential_type_options",
]);
const APPEARANCE_RPCS = Object.freeze([
  "public_site_appearance",
  "public_site_appearance_asset",
  "staff_site_appearance_overview",
  "staff_site_appearance_versions",
  "staff_site_appearance_version",
  "staff_site_appearance_preview",
  "staff_site_appearance_assets",
  "staff_site_appearance_asset",
  "staff_save_site_appearance_draft",
  "staff_publish_site_appearance",
  "staff_restore_site_appearance",
  "staff_reset_site_appearance",
  "staff_discard_site_appearance_draft",
  "staff_upload_site_appearance_asset",
]);
const PAYMENT_ADAPTER = "src/infrastructure/payments/payment-adapter.ts";
const PAYMENT_RPCS = Object.freeze([
  "client_request_payment",
  "client_payment_receipt",
  "client_payment_checkout",
  "client_authorize_payment",
  "attorney_payment_earnings",
  "staff_finance_payments",
  "staff_finance_payment",
  "staff_finance_ledger",
  "staff_finance_receipts",
  "staff_finance_exceptions",
  "staff_request_refund",
  "staff_assign_reconciliation_exception",
  "staff_resolve_reconciliation_exception",
  "staff_request_reconciliation",
  // DEV-001 (20261129010000): one payment's dispute events for finance staff.
  "staff_payment_dispute_events",
  // DEV-001 (journey fixes, S-FIN-1): the release of an uncaptured
  // authorization (MVP-001 S11, 20261127020000), now offered to finance staff.
  "staff_request_release",
  // DEV-001 pass 3 (20261202020000, REC-4): one payment's Consultation id for
  // finance staff.
  "staff_payment_consultation",
  // DEV-001 pass 8 (20261206030000, hosted E2E D12): the parties of payments
  // for finance staff.
  "staff_finance_payment_parties",
  // DEV-001 pass 10 (20261208010000): one Consultation's latest payment id
  // for finance staff (the staff consultation record's link).
  "staff_consultation_payment",
  // DEV-001 release 6 pass 18b (20261215010000): whether a payment review of
  // the client's own payment attempt is open, called the same way.
  "client_payment_review_open",
  // DEV-001 release 6 pass 18d (20261217030000): one payment's refund
  // requests and one page of every refund request for finance staff.
  "staff_finance_refund_requests",
  "staff_finance_refunds",
  // DEV-001 release 6 pass 18d (20261217040000): the payment of one of the
  // attorney's own Consultations, called the same way.
  "attorney_consultation_payment",
]);
const CAPABILITY_PREDICATE_RPC =
  'const result = await client.rpc("has_staff_capability", {\n                p_capability: capability,\n                p_jurisdiction: jurisdictionId,\n                p_any_jurisdiction: anyJurisdiction,\n              });';
const CONFIGURATION_REQUEST_CLIENT =
  "const client: RequestClient | null = await withinDeadline(\n      clientSource,\n      null,\n      deadlineMs,\n    );";
const RPC_OCCURRENCES = Object.freeze({
  // The quota decision and (MVP-001 S2) the three job worker calls and the
  // four authentication-abuse decision calls, and (MVP-001 S3 part 2) the
  // one AI suggestion recording call.
  [PRIVILEGED_MODULE]:
    1 +
    Object.keys(JOB_WORKER_RPCS).length +
    Object.keys(AUTHENTICATION_ABUSE_RPCS).length +
    Object.keys(AI_SUGGESTION_RPCS).length +
    // MVP-001 S7: the three payment recording calls.
    Object.keys(PAYMENT_RECORDING_RPCS).length +
    // MVP-001 S9: the three media recording calls.
    Object.keys(MEDIA_RECORDING_RPCS).length +
    // MVP-001 S10: the three notification recording calls.
    Object.keys(NOTIFICATION_RECORDING_RPCS).length +
    // The reviewed Staging access gate design (P2-925, DEV-001): the one
    // deployment identity call.
    1 +
    // DEV-001 release 6 pass 18g: the public read site key call and the two
    // recovery arm calls (authenticator_email_challenge_arm,
    // authenticator_replacement_grant_arm) // DEV-001
    3,
  // MVP-001 S1: the staff adapter's second RPC is exactly the PS-A2
  // environment accessor, pinned by name below. DEV-001 release 5
  // (20261210050000): its third is exactly the application's account read,
  // staff_attorney_account_identity, pinned by name below. DEV-001 release
  // 6 (pass 18a, 20261214010000): its fourth and fifth are exactly the
  // approved-unlisted read and the activation-state read, pinned by name
  // below. DEV-001 release 6 staging fixes (H1, 20261220020000): its sixth
  // is exactly the batched scope read, staff_capability_jurisdictions,
  // pinned by name below.
  [STAFF_ADAPTER]: 6,
  [REQUEST_WRITE_MODULE]: 2,
  [APPLICANT_ADAPTER]: 2,
  [CLIENT_INTAKE_ADAPTER]: CLIENT_INTAKE_RPCS.length,
  // The configuration functions and predicate, plus the environment accessor
  // and (DEV-001 release 6 staging fixes, H1) the batched scope read
  // staff_capability_jurisdictions, pinned by name below.
  [CONFIGURATION_ADAPTER]: CONFIGURATION_RPCS.length + 2,
  // MVP-001 S3: the five resource functions.
  [PROTECTED_RESOURCE_ADAPTER]: PROTECTED_RESOURCE_RPCS.length,
  // MVP-001 S4: the nine schedule functions.
  [SCHEDULE_ADAPTER]: SCHEDULE_RPCS.length,
  // MVP-001 S5: the five discovery and referral functions, plus the
  // environment accessor.
  [DISCOVERY_ADAPTER]: DISCOVERY_RPCS.length + 1,
  // MVP-001 S6: the eight request functions, plus the environment accessor.
  [REQUEST_ADAPTER]: REQUEST_RPCS.length + 1,
  // MVP-001 S6 PS-A3: the four offer functions, plus the environment
  // accessor.
  [OFFER_ADAPTER]: OFFER_RPCS.length + 1,
  // MVP-001 S7: the fourteen payment functions, plus the environment
  // accessor.
  [PAYMENT_ADAPTER]: PAYMENT_RPCS.length + 1,
  // MVP-001 S8: the four attorney request functions, plus the environment
  // accessor.
  [ATTORNEY_REQUEST_ADAPTER]: ATTORNEY_REQUEST_RPCS.length + 1,
  // MVP-001 S9: the six Consultation functions, plus the environment
  // accessor.
  [CONSULTATION_ADAPTER]: CONSULTATION_RPCS.length + 1,
  // MVP-001 S10: the eight communication and notification center functions
  // (PS-A5: and the three versioning functions), plus the environment
  // accessor.
  [COMMUNICATION_ADAPTER]: COMMUNICATION_RPCS.length + 1,
  // MVP-001 S11: the twenty-three completion functions, plus the environment
  // accessor.
  [COMPLETION_ADAPTER]: COMPLETION_RPCS.length + 1,
  // MVP-001 S11 pass 2: the fifteen operations functions, plus the
  // environment accessor.
  [OPERATIONS_ADAPTER]: OPERATIONS_RPCS.length + 1,
  // MVP-001 S11 pass 2B: the six workspace reads (no change, so no
  // environment accessor).
  [WORKSPACE_ADAPTER]: WORKSPACE_RPCS.length,
  // MVP-001 S11 PS-A6: the thirteen privacy and security functions, plus the
  // environment accessor.
  [PRIVACY_ADAPTER]: PRIVACY_RPCS.length + 1,
  // DEV-001: website & appearance studio: the fourteen appearance functions,
  // plus the environment accessor.
  [APPEARANCE_ADAPTER]: APPEARANCE_RPCS.length + 1,
  // DEV-001 pass 5: the practice-area functions and reads.
  [PRACTICE_AREA_ADAPTER]: PRACTICE_AREA_RPCS.length,
  [STAFF_PRACTICE_AREA_ADAPTER]: STAFF_PRACTICE_AREA_RPCS.length,
  // DEV-001 pass 6: the staff dashboard reads.
  [STAFF_DASHBOARD_ADAPTER]: STAFF_DASHBOARD_RPCS.length,
  // DEV-001 pass 5 (Feature 4): the attorney photo functions and reads.
  [ATTORNEY_PHOTO_ADAPTER]: ATTORNEY_PHOTO_RPCS.length,
  // DEV-001 pass 11: the application history read (DEV-001 release 4: and
  // the listing readiness read).
  [ATTORNEY_PROFESSIONAL_ADAPTER]: ATTORNEY_PROFESSIONAL_RPCS.length,
  // DEV-001 release 6 (pass 17c1; DEC-20261201-MFA-ACTIVATION): the
  // enrolment record, asked only once a session is verified with a second
  // factor (account_record_mfa_enrolment; no argument).
  ["src/infrastructure/identity/enrolment-recorder.ts"]: 1,
  // DEV-001 release 6 (pass 18d, 20261217010000): the reset cutoff read,
  // asked only once a session is verified with a second factor
  // (account_session_reset_cutoff_met; no argument).
  ["src/infrastructure/identity/reset-cutoff-source.ts"]: 1,
  // DEV-001 release 6 (pass 18a, 20261214010000): the attorney's own
  // activation read and Go live / Pause command (no identity argument),
  // pinned by name below.
  ["src/infrastructure/professional/marketplace-activation-adapter.ts"]: 2,
  // DEV-001 release 6 staging fixes (P4, 20261221020000): the person's own
  // preferences, the client's time zone read and command and the
  // notification preference read and command (no identity argument), pinned
  // by name below.
  ["src/infrastructure/workspaces/preference-adapter.ts"]: 4,
  // DEV-001 (Saved attorneys): the client's own saved list and keys reads
  // and the one save or remove command (no identity argument).
  ["src/infrastructure/workspaces/saved-attorney-adapter.ts"]: 3,
  // DEV-001 (booking materials): the documents, the attorney's materials
  // state, materials and attestation, and the disclosure switch's read and
  // change.
  ["src/infrastructure/workspaces/request-materials-adapter.ts"]: 11,
  // DEV-001 (review reports): the attorney's published reviews, the report
  // command and the staff list of reported reviews.
  ["src/infrastructure/consultations/review-reports-adapter.ts"]: 3,
  // DEV-001 (saved payment methods): the client's own payment method context,
  // saved list and removal reference reads and the five commands that record
  // the customer, the consent and setup, the card, the closing of a setup and
  // the removal (no identity argument).
  ["src/infrastructure/workspaces/payment-method-adapter.ts"]: 8,
  // DEV-001 release 6 (pass 18c; 20261216020000 and 20261216030000): the
  // reference catalogs' six staff reads and five staff commands, each one
  // named call with only its named arguments (no actor) // DEV-001
  // DEV-001 release 6 (pass 18d, 20261217010000): plus the identity-check
  // record command (staff_record_authenticator_recovery_check); the reset now
  // calls staff_reset_attorney_authenticator_checked in place of the earlier
  // single-method reset, so twelve named calls in all // DEV-001
  // DEV-001 release 6 (pass 18g, 20261219010000): plus the phone check
  // record, the email check start and the email code check
  // (staff_record_authenticator_phone_check,
  // staff_begin_authenticator_email_check,
  // staff_verify_authenticator_email_code), fifteen in all // DEV-001
  ["src/infrastructure/staff/staff-catalogs-adapter.ts"]: 16,
  // and the attorney's own authenticator-reset notice (no argument; the
  // database derives the caller) // DEV-001
  ["src/infrastructure/identity/authenticator-reset-notice-adapter.ts"]: 1,
  // DEV-001 release 6 (pass 18g, 20261219010000): the attorney's own
  // replacement link reads and commands, each with only the link's token or
  // no argument (account_replacement_enrolment_status,
  // account_replacement_enrolment_begin,
  // account_redeem_replacement_enrolment,
  // account_authenticator_replacement) // DEV-001
  ["src/infrastructure/identity/authenticator-replacement-adapter.ts"]: 4,
  // DEV-001 release 6 staging fixes (P2, 20261222010000 to 20261222050000):
  // the consultation timing adapter's four reads (consultation_timing_view,
  // consultation_timing_views, staff_consultation_timing and the audited
  // staff_consultation_end_reason_note) and ten commands, each called by its
  // literal name once (the reasoned early end goes through the completion
  // adapter's one consultation_end_early call; the environment binding
  // through the consultation adapter's own accessor) // DEV-001
  ["src/infrastructure/consultations/consultation-timing-adapter.ts"]: 14,
  // DEV-001 release 6 staging fixes (P3, 20261224020000): the time-change
  // adapter's three commands (client_request_time_change,
  // attorney_decide_time_change, client_withdraw_time_change) and four reads
  // (consultation_time_change_states, client_time_change_starts,
  // attorney_time_changes, staff_consultation_time_changes), each called by
  // its literal name once (the environment binding through the consultation
  // adapter's own accessor) // DEV-001
  // DEV-001 release 6 staging fixes (P3 limitations, 20261224050000) re-pin:
  // two more reads (attorney_consultation_client_zones,
  // attorney_released_times), each called by its literal name once // DEV-001
  ["src/infrastructure/consultations/time-change-adapter.ts"]: 9,
  // DEV-001 (application identity, 20261231010000): the applicant's own
  // identity state read and three commands (attorney_identity_state,
  // attorney_save_identity_item, resource_begin_identity_document,
  // attorney_resubmit_identity_item), and the staff setting read and command
  // and the package read and decision (staff_identity_requirements,
  // staff_set_identity_requirements, staff_identity_package,
  // staff_decide_identity_item), each called by its literal name once
  // through the request's own session (the database derives the caller).
  ["src/infrastructure/professional/identity-adapter.ts"]: 4,
  ["src/infrastructure/staff/staff-identity-adapter.ts"]: 4,
});

// codes: app/ and src/ source paths mapped to their comment-free code.
function assertQuotaRpcContract(codes) {
  for (const [file, code] of codes) {
    for (const name of CLIENT_INTAKE_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === CLIENT_INTAKE_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
    }
    if (file === CLIENT_INTAKE_ADAPTER) {
      assert.doesNotMatch(code, /createClient\b|ADMIN_KEY|service_role/i);
    }
    for (const name of CONFIGURATION_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === CONFIGURATION_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
    }
    for (const name of PROTECTED_RESOURCE_RPCS) {
      assert.equal(
        code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
        file === PROTECTED_RESOURCE_ADAPTER ? 2 : 0,
        `${file}: ${name}`,
      );
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\("${name}", \\{`, "g"))?.length ??
          0,
        file === PROTECTED_RESOURCE_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
    }
    for (const name of SCHEDULE_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === SCHEDULE_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== SCHEDULE_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    if (file === SCHEDULE_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        SCHEDULE_RPCS.length,
      );
      assert.doesNotMatch(
        code,
        /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning/i,
      );
    }
    for (const name of DISCOVERY_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === DISCOVERY_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== DISCOVERY_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    if (file === DISCOVERY_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        DISCOVERY_RPCS.length + 1,
      );
      assert.doesNotMatch(
        code,
        /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning|\.from\(/i,
      );
    }
    for (const name of REQUEST_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === REQUEST_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== REQUEST_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    if (file === REQUEST_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        REQUEST_RPCS.length + 1,
      );
      assert.doesNotMatch(
        code,
        /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning|\.from\(/i,
      );
    }
    // MVP-001 S6 PS-A3: the offer functions, as for the request functions.
    for (const name of OFFER_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === OFFER_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== OFFER_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    if (file === OFFER_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        OFFER_RPCS.length + 1,
      );
      assert.doesNotMatch(
        code,
        /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning|\.from\(/i,
      );
    }
    // MVP-001 S8: the attorney request functions, as for the offer functions.
    for (const name of ATTORNEY_REQUEST_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === ATTORNEY_REQUEST_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== ATTORNEY_REQUEST_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    if (file === ATTORNEY_REQUEST_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        ATTORNEY_REQUEST_RPCS.length + 1,
      );
      assert.doesNotMatch(
        code,
        /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning|\.from\(/i,
      );
    }
    // MVP-001 S9: the Consultation functions, as for the offer functions.
    for (const name of CONSULTATION_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === CONSULTATION_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== CONSULTATION_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    if (file === CONSULTATION_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        CONSULTATION_RPCS.length + 1,
      );
      assert.doesNotMatch(
        code,
        /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning|\.from\(/i,
      );
    }
    // MVP-001 S10: the communication functions, as for the Consultation
    // functions.
    for (const name of COMMUNICATION_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === COMMUNICATION_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== COMMUNICATION_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    if (file === COMMUNICATION_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        COMMUNICATION_RPCS.length + 1,
      );
      assert.doesNotMatch(
        code,
        /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning|\.from\(/i,
      );
    }
    // MVP-001 S11: the completion functions, as for the communication
    // functions.
    for (const name of COMPLETION_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === COMPLETION_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== COMPLETION_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    if (file === COMPLETION_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        COMPLETION_RPCS.length + 1,
      );
      assert.doesNotMatch(
        code,
        /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning|\.from\(/i,
      );
    }
    // MVP-001 S11 pass 2: the operations functions, as for the completion
    // functions.
    for (const name of OPERATIONS_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === OPERATIONS_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== OPERATIONS_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    if (file === OPERATIONS_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        OPERATIONS_RPCS.length + 1,
      );
      assert.doesNotMatch(
        code,
        /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning|\.from\(/i,
      );
    }
    // MVP-001 S11 pass 2B: the workspace reads, as for the operations
    // functions.
    for (const name of WORKSPACE_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === WORKSPACE_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== WORKSPACE_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    if (file === WORKSPACE_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        WORKSPACE_RPCS.length,
      );
      assert.doesNotMatch(
        code,
        /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning|\.from\(|deployment_environment_identity/i,
      );
    }
    // MVP-001 S11 PS-A6: the privacy and security functions, as for the
    // operations functions.
    for (const name of PRIVACY_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === PRIVACY_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== PRIVACY_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    if (file === PRIVACY_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        PRIVACY_RPCS.length + 1,
      );
      assert.doesNotMatch(
        code,
        /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning|\.from\(/i,
      );
    }
    // DEV-001: website & appearance studio: the appearance functions, as for
    // the privacy and security functions.
    for (const name of APPEARANCE_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === APPEARANCE_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== APPEARANCE_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    // DEV-001 pass 5: the practice-area functions, each exactly once in its
    // own adapter and named nowhere else.
    for (const [adapter, names] of [
      [PRACTICE_AREA_ADAPTER, PRACTICE_AREA_RPCS],
      [STAFF_PRACTICE_AREA_ADAPTER, STAFF_PRACTICE_AREA_RPCS],
      // DEV-001 pass 6: the staff dashboard reads.
      [STAFF_DASHBOARD_ADAPTER, STAFF_DASHBOARD_RPCS],
      // DEV-001 pass 5 (Feature 4).
      [ATTORNEY_PHOTO_ADAPTER, ATTORNEY_PHOTO_RPCS],
    ]) {
      for (const name of names) {
        assert.equal(
          code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
            0,
          file === adapter ? 1 : 0,
          `${file}: ${name}`,
        );
        if (file !== adapter) {
          assert.equal(
            code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
            0,
            `${file}: ${name}`,
          );
        }
      }
      if (file === adapter) {
        assert.equal(
          code.match(/client\.rpc\("[a-z_]+"/g)?.length,
          names.length,
        );
        assert.doesNotMatch(
          code,
          /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning/i,
        );
      }
    }
    // DEV-001 pass 11: the professional adapter's one read, exactly once
    // and named nowhere else, made on the request-scoped client of its
    // unprivileged reads port (the adapter's privileged provisioning port is
    // the server-only module's, which makes no database function call).
    for (const name of ATTORNEY_PROFESSIONAL_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === ATTORNEY_PROFESSIONAL_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== ATTORNEY_PROFESSIONAL_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    if (file === ATTORNEY_PROFESSIONAL_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        ATTORNEY_PROFESSIONAL_RPCS.length,
      );
      assert.ok(
        code.includes(
          'applicationHistory: async () =>\n          rowsResultOf(await client.rpc("attorney_application_history")),',
        ),
      );
      // DEV-001 release 4: no argument; the database derives the caller.
      assert.ok(
        code.includes(
          'listingReadiness: async () =>\n          rowsResultOf(await client.rpc("attorney_listing_readiness")),',
        ),
      );
      assert.doesNotMatch(code, /admin\.rpc|adminKey|ADMIN_KEY|service_role/);
    }
    if (file === APPEARANCE_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        APPEARANCE_RPCS.length + 1,
      );
      assert.doesNotMatch(
        code,
        /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning|\.from\(/i,
      );
    }
    // MVP-001 S7: the payment functions, as for the offer functions.
    for (const name of PAYMENT_RPCS) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === PAYMENT_ADAPTER ? 1 : 0,
        `${file}: ${name}`,
      );
      if (file !== PAYMENT_ADAPTER) {
        assert.equal(
          code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
          0,
          `${file}: ${name}`,
        );
      }
    }
    if (file === PAYMENT_ADAPTER) {
      assert.equal(
        code.match(/client\.rpc\("[a-z_]+"/g)?.length,
        PAYMENT_RPCS.length + 1,
      );
      assert.doesNotMatch(
        code,
        /\badmin\b|createClient\b|adminKey|ADMIN_KEY|service_role|registration-provisioning|\.from\(/i,
      );
    }
    assert.equal(
      code.match(/\brpc\b/gi)?.length ?? 0,
      RPC_OCCURRENCES[file] ?? 0,
      file,
    );
    assert.equal(
      code.match(/has_manage_attorney_verification_scope/g)?.length ?? 0,
      file === STAFF_ADAPTER ? 1 : 0,
      file,
    );
    // DEV-001 release 6 (pass 18a): the staff adapter's two activation
    // reads and the attorney's own activation read and command, each by
    // name, once, and nowhere else.
    for (const [name, owner] of [
      ["staff_approved_unlisted_attorneys", STAFF_ADAPTER],
      ["staff_attorney_marketplace_listings", STAFF_ADAPTER],
      [
        "attorney_marketplace_activation",
        "src/infrastructure/professional/marketplace-activation-adapter.ts",
      ],
      [
        "attorney_set_marketplace_listing",
        "src/infrastructure/professional/marketplace-activation-adapter.ts",
      ],
      // DEV-001 release 6 staging fixes (P4): the person's own preferences.
      ...[
        "client_time_zone",
        "client_set_time_zone",
        "notification_preferences",
        "notification_set_preference",
      ].map((name) => [
        name,
        "src/infrastructure/workspaces/preference-adapter.ts",
      ]),
    ]) {
      assert.equal(
        code.match(new RegExp(`client\\.rpc\\(\\s*"${name}"`, "g"))?.length ??
          0,
        file === owner ? 1 : 0,
        `${file}: ${name}`,
      );
    }
    // DEV-001 release 6 staging fixes (P4): and no other file names any of
    // the four preference functions.
    for (const name of [
      "client_time_zone",
      "client_set_time_zone",
      "notification_preferences",
      "notification_set_preference",
    ]) {
      assert.equal(
        code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
        file === "src/infrastructure/workspaces/preference-adapter.ts" ? 1 : 0,
        `${file}: ${name}`,
      );
    }
    // DEV-001 release 6 staging fixes (H1): the batched scope read, by
    // name, once in each of the two staff adapters, and nowhere else.
    assert.equal(
      code.match(/client\.rpc\("staff_capability_jurisdictions", \{/g)
        ?.length ?? 0,
      file === STAFF_ADAPTER || file === CONFIGURATION_ADAPTER ? 1 : 0,
      file,
    );
    assert.equal(
      code.match(/staff_capability_jurisdictions/g)?.length ?? 0,
      file === STAFF_ADAPTER || file === CONFIGURATION_ADAPTER ? 1 : 0,
      file,
    );
    // DEV-001 release 5: the staff adapter's account read, by name, once.
    assert.equal(
      code.match(/client\.rpc\("staff_attorney_account_identity", \{/g)
        ?.length ?? 0,
      file === STAFF_ADAPTER ? 1 : 0,
      file,
    );
    assert.equal(
      code.match(/client\.rpc\("deployment_environment_identity"\)/g)?.length ??
        0,
      file === STAFF_ADAPTER ||
        file === CONFIGURATION_ADAPTER ||
        file === DISCOVERY_ADAPTER ||
        file === REQUEST_ADAPTER ||
        file === OFFER_ADAPTER ||
        file === PAYMENT_ADAPTER ||
        file === ATTORNEY_REQUEST_ADAPTER ||
        file === CONSULTATION_ADAPTER ||
        file === COMMUNICATION_ADAPTER ||
        file === COMPLETION_ADAPTER ||
        file === OPERATIONS_ADAPTER ||
        // MVP-001 S11 PS-A6: the privacy adapter's environment accessor.
        file === PRIVACY_ADAPTER ||
        // DEV-001: website & appearance studio: the appearance adapter's
        // environment accessor.
        file === APPEARANCE_ADAPTER
        ? 1
        : 0,
      file,
    );
    assert.equal(
      code.match(/registration_quota_decide/g)?.length ?? 0,
      file === PRIVILEGED_MODULE ? 1 : 0,
      file,
    );
    for (const [name, call] of [
      ...Object.entries(JOB_WORKER_RPCS),
      ...Object.entries(AUTHENTICATION_ABUSE_RPCS),
      ...Object.entries(AI_SUGGESTION_RPCS),
      ...Object.entries(PAYMENT_RECORDING_RPCS),
      ...Object.entries(MEDIA_RECORDING_RPCS),
      ...Object.entries(NOTIFICATION_RECORDING_RPCS),
    ]) {
      assert.equal(
        code.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0,
        file === PRIVILEGED_MODULE ? 1 : 0,
        `${file}: ${name}`,
      );
      assert.equal(
        code.split(call).length,
        file === PRIVILEGED_MODULE ? 2 : 1,
        `${file}: ${name}`,
      );
    }
  }
  const staffAdapter = codes.get(STAFF_ADAPTER);
  assert.equal(staffAdapter.split(SCOPE_PREDICATE_RPC).length, 2);
  // Its receiver is the request's own client, built from the request client
  // source, and never a privileged client or the any-jurisdiction mode. The
  // staff adapter builds that request client in exactly two places: its read
  // port and its P3-904 write port.
  assert.equal(
    staffAdapter.split(
      "const client = await withinDeadline(clientSource, null, deadlineMs);",
    ).length,
    3,
  );
  assert.doesNotMatch(
    staffAdapter,
    /\badmin\b|createClient\b|adminKey|allow_any_jurisdiction: true/,
  );
  // The configuration adapter: every RPC is a literal call by its own name
  // (no computed, destructured, or dynamic target), the predicate is called
  // with exactly its three named arguments, and the request client is built
  // in exactly two places, its read port and its write port.
  const configurationAdapter = codes.get(CONFIGURATION_ADAPTER);
  assert.equal(
    configurationAdapter.match(/client\.rpc\("[a-z_]+"/g)?.length,
    RPC_OCCURRENCES[CONFIGURATION_ADAPTER],
  );
  assert.equal(configurationAdapter.split(CAPABILITY_PREDICATE_RPC).length, 2);
  assert.equal(
    configurationAdapter.split(CONFIGURATION_REQUEST_CLIENT).length,
    3,
  );
  assert.doesNotMatch(
    configurationAdapter,
    /\badmin\b|createClient\b|adminKey|registration-provisioning|has_manage_attorney_verification_scope/,
  );
  for (const file of [REQUEST_WRITE_MODULE, APPLICANT_ADAPTER]) {
    const code = codes.get(file);
    assert.equal(code.match(/\.rpc\(/g).length, 1, file);
    assert.doesNotMatch(
      code,
      /\badmin\b|createClient\b|adminKey|registration_quota_decide|has_manage_attorney_verification_scope/,
      file,
    );
  }
  assert.match(
    codes.get(REQUEST_WRITE_MODULE),
    /return writeAnswerOf\(await client\.rpc\(name, args\)\);/,
  );
  assert.match(
    codes.get(APPLICANT_ADAPTER),
    /rowsResultOf\(await client\.rpc\("attorney_start_application"\)\)/,
  );
  const provisioning = codes.get(PRIVILEGED_MODULE);
  assert.ok(provisioning.endsWith(`\n${QUOTA_DECISION_RPC}`));
  assert.match(
    provisioning,
    /\nconst DIGEST = \/\^\[0-9a-f\]\{64\}\$\/;\n\nfunction isDigest\(value: unknown\): value is string \{\n {2}return typeof value === "string" && DIGEST\.test\(value\);\n\}\n\nfunction isMaximum\(value: unknown\): value is number \{\n {2}return Number\.isSafeInteger\(value\) && \(value as number\) >= 1;\n\}\n/,
  );
  // Ten privileged clients (Admin provisioning, the P3-002
  // attorney-applicant provisioning, the P3-003 professional and staff
  // verification provisioning, the quota decision, the MVP-001 S2
  // operational job worker, the MVP-001 S2 authentication-abuse decisions,
  // the MVP-001 S3 protected storage port, the MVP-001 S3 part 2 AI
  // suggestion recording port, and the MVP-001 S7 payment recording port;
  // MVP-001 S9: eleven with the media recording port; MVP-001 S10: twelve
  // with the notification recording port; the reviewed Staging access gate
  // design, P2-925 under DEV-001: thirteen with the deployment identity port)
  // and one publishable client (the confirmation request), each built only
  // from the verified binding. DEV-001 release 6 pass 18g: fifteen
  // privileged clients with the public read site key port and the recovery
  // arm port // DEV-001
  assert.equal(
    provisioning.match(
      /\bcreate\(binding\.url, binding\.adminKey, clientOptions\(\)\)/g,
    ).length,
    15,
  );
  assert.equal(provisioning.match(/\bcreate\(/g).length, 16);
  assert.equal(provisioning.match(/\bbinding\.publishableKey\b/g).length, 1);
  assert.equal(provisioning.match(/\bbinding\.adminKey\b/g).length, 15);
  // The reviewed Staging access gate design (P2-925, DEV-001): the deployment
  // identity port is built like the other ports, the verified binding first
  // and then its one cookie-free privileged client, never returned; it sits
  // in its own section between the binding check and the payment recording
  // port, offers exactly its one read, makes exactly the one literal accessor
  // call with no argument under its two-second deadline, answers rows or
  // unreadable, and reads or writes no table and calls nothing else.
  const identityStart = provisioning.indexOf(
    "export async function createDeploymentIdentityPort(",
  );
  const identityEnd = provisioning.indexOf(
    "export async function createPaymentRecorder(",
  );
  assert.ok(
    provisioning.indexOf("export function hasPrivilegedProjectBinding(") <
      identityStart && identityStart < identityEnd,
  );
  const identity = provisioning.slice(identityStart, identityEnd);
  assert.match(
    identity,
    /\): Promise<\{ readonly read: \(\) => Promise<RowsResult> \} \| null> \{\n {2}const binding = readProjectBinding\(environment\);\n {2}if \(binding === null\) \{\n {4}return null;\n {2}\}\n {2}const admin = create\(binding\.url, binding\.adminKey, clientOptions\(\)\);\n {2}return Object\.freeze\(\{\n {4}read: async \(\) => \{\n {6}try \{\n {8}return rowsResultOf\(\n {10}await admin\n/,
  );
  assert.deepEqual(
    [...identity.matchAll(/^ {4}(\w+): async /gm)].map((match) => match[1]),
    ["read"],
  );
  assert.equal(identity.split(DEPLOYMENT_IDENTITY_RPC).length, 2);
  assert.equal(identity.match(/\.rpc\(/g).length, 1);
  assert.equal(identity.match(/deployment_environment_identity/g).length, 1);
  assert.match(identity, /\} catch \{\n {8}return UNREADABLE_ROWS;\n {6}\}/);
  assert.match(provisioning, /^const IDENTITY_CALL_DEADLINE_MS = 2000;$/m);
  assert.equal(
    provisioning.match(/deployment_environment_identity/g).length,
    1,
  );
  assert.doesNotMatch(
    identity,
    /\.from\(|\.storage\b|\.insert\(|\.update\(|\.upsert\(|\.delete\(|auth\.admin|deployment_environment\b|record_deployment_environment|return admin\b|admin[,;)]|process\.env|\.\.\./,
  );
  // DEV-001 release 6 pass 18g (owner decisions #54, #55 and #57): the
  // public read site key port and the recovery arm port are built like the
  // other ports, the verified binding first and then one cookie-free
  // privileged client each, never returned; they sit in their own sections
  // after the quota decision helpers and before the quota decision itself,
  // which stays last, offer exactly their reads and arms, make exactly their literal
  // calls under their deadlines, send only the checked uuid and hash, and
  // read or write no table, Auth account or storage and call nothing else.
  const siteKeyStart = provisioning.indexOf(
    "export async function createPublicReadSiteKeyPort(",
  );
  const armStart = provisioning.indexOf(
    "export async function createRecoveryArmPort(",
  );
  const quotaDecisionStart = provisioning.indexOf(
    "export async function decideQuotaRpc(",
  );
  assert.ok(
    provisioning.indexOf("function isMaximum(") < siteKeyStart &&
      siteKeyStart < armStart &&
      armStart < quotaDecisionStart,
  );
  const siteKey = provisioning.slice(siteKeyStart, armStart);
  assert.match(
    siteKey,
    /\): Promise<\{ readonly read: \(\) => Promise<string \| null> \} \| null> \{\n {2}const binding = readProjectBinding\(environment\);\n {2}if \(binding === null\) \{\n {4}return null;\n {2}\}\n {2}const admin = create\(binding\.url, binding\.adminKey, clientOptions\(\)\);\n {2}return Object\.freeze\(\{\n {4}read: async \(\) => \{\n/,
  );
  assert.equal(siteKey.match(/\.rpc\(/g).length, 1);
  assert.match(
    siteKey,
    /\.rpc\("public_read_site_key"\)\n {10}\.abortSignal\(AbortSignal\.timeout\(SITE_KEY_CALL_DEADLINE_MS\)\);/,
  );
  assert.match(provisioning, /^const SITE_KEY_CALL_DEADLINE_MS = 2000;$/m);
  assert.equal(provisioning.match(/public_read_site_key\b/g).length, 1);
  const arm = provisioning.slice(armStart, quotaDecisionStart);
  assert.match(
    arm,
    /\n {2}const binding = readProjectBinding\(environment\);\n {2}if \(binding === null\) \{\n {4}return null;\n {2}\}\n {2}const admin = create\(binding\.url, binding\.adminKey, clientOptions\(\)\);\n {2}return Object\.freeze\(\{\n {4}armEmailChallenge: async /,
  );
  assert.deepEqual(
    [...arm.matchAll(/^ {4}(\w+): async /gm)].map((match) => match[1]),
    ["armEmailChallenge", "armReplacementGrant"],
  );
  assert.equal(arm.match(/\.rpc\(/g).length, 2);
  assert.equal(
    arm.match(/\.abortSignal\(AbortSignal\.timeout\(ARM_CALL_DEADLINE_MS\)\)/g)
      .length,
    2,
  );
  assert.match(
    arm,
    /if \(!ARM_UUID\.test\(challengeId\) \|\| !ARM_HASH\.test\(codeHash\)\) \{\n {10}return null;\n {8}\}\n {8}return armAnswerOf\(\n {10}await admin\n {12}\.rpc\("authenticator_email_challenge_arm", \{\n {14}p_challenge_id: challengeId,\n {14}p_code_hash: codeHash,\n {12}\}\)/,
  );
  assert.match(
    arm,
    /if \(!ARM_UUID\.test\(resetId\) \|\| !ARM_HASH\.test\(tokenHash\)\) \{\n {10}return null;\n {8}\}\n {8}return armAnswerOf\(\n {10}await admin\n {12}\.rpc\("authenticator_replacement_grant_arm", \{\n {14}p_reset_id: resetId,\n {14}p_token_hash: tokenHash,\n {12}\}\)/,
  );
  assert.match(provisioning, /^const ARM_CALL_DEADLINE_MS = 5000;$/m);
  for (const section of [siteKey, arm]) {
    assert.doesNotMatch(
      section,
      /\.from\(|\.storage\b|\.insert\(|\.update\(|\.upsert\(|\.delete\(|auth\.admin|return admin\b|admin[,;)]|process\.env|\.\.\./,
    );
  }
  // The worker port is built exactly like the other ports: the verified
  // binding first, then its one cookie-free privileged client, never
  // returned; it offers exactly the three worker calls and nothing else.
  const workerStart = provisioning.indexOf(
    "export async function createJobWorkerPort(",
  );
  const workerEnd = provisioning.indexOf("const MAX_IDS = 500;");
  assert.ok(workerStart > 0 && workerEnd > workerStart);
  const worker = provisioning.slice(workerStart, workerEnd);
  assert.match(
    worker,
    /\): Promise<JobWorkerPort \| null> \{\n {2}const binding = readProjectBinding\(environment\);\n {2}if \(binding === null\) \{\n {4}return null;\n {2}\}\n {2}const admin = create\(binding\.url, binding\.adminKey, clientOptions\(\)\);\n {2}return Object\.freeze\(\{\n {4}claim: async /,
  );
  // DEV-001 pass 5: and the scoped claim of one matter.
  assert.deepEqual(
    [...worker.matchAll(/^ {4}(\w+): async /gm)].map((match) => match[1]),
    ["claim", "claimScoped", "complete", "fail"],
  );
  // DEV-001 release 6 staging fixes (M3): the scoped claim makes one of two
  // calls, by whether the scope names a job type.
  assert.equal(worker.match(/\.rpc\(/g).length, 5);
  assert.doesNotMatch(
    worker,
    /\.from\(|\.insert\(|\.update\(|\.upsert\(|\.delete\(|auth\.admin|job_enqueue|job_cancel_for_subject|operational_jobs|return admin\b|admin[,;)]|process\.env|\.\.\./,
  );
  // MVP-001 S2 (PS-A4): the authentication-abuse port is built the same
  // way, sits in its own section before the worker port, offers exactly its
  // four decision calls, and never reads or writes a table, an Auth
  // account, or the counters directly.
  const abuseStart = provisioning.indexOf(
    "export async function createAuthenticationAbusePort(",
  );
  assert.ok(abuseStart > 0 && abuseStart < workerStart);
  const abuse = provisioning.slice(abuseStart, workerStart);
  assert.match(
    abuse,
    /\): Promise<AuthenticationAbusePort \| null> \{\n {2}const binding = readProjectBinding\(environment\);\n {2}if \(binding === null\) \{\n {4}return null;\n {2}\}\n {2}const admin = create\(binding\.url, binding\.adminKey, clientOptions\(\)\);\n {2}return Object\.freeze\(\{\n {4}reserve: async /,
  );
  assert.deepEqual(
    [...abuse.matchAll(/^ {4}(\w+): async /gm)].map((match) => match[1]),
    ["reserve", "recordFailure", "recordSuccess", "reportUnavailable"],
  );
  assert.equal(abuse.match(/\.rpc\(/g).length, 4);
  assert.equal(
    abuse.match(
      /\.abortSignal\(AbortSignal\.timeout\(ABUSE_CALL_DEADLINE_MS\)\)/g,
    ).length,
    4,
  );
  assert.match(provisioning, /^const ABUSE_CALL_DEADLINE_MS = 2000;$/m);
  assert.doesNotMatch(
    abuse,
    /\.from\(|\.insert\(|\.update\(|\.upsert\(|\.delete\(|auth\.admin|authentication_abuse_counters|audit_events|return admin\b|admin[,;)]|process\.env|\.\.\./,
  );
  // MVP-001 S3: the protected storage port is built the same way, sits in
  // its own section before the authentication-abuse port, offers exactly its
  // two operations, works only in the one private bucket at the path it
  // derives from a resource id, never replaces an object, signs for the fixed
  // short lifetime only, and offers no listing, reading, moving, copying,
  // replacing, public URL, removal, table access, or database call.
  const storageStart = provisioning.indexOf(
    "export async function createProtectedStoragePort(",
  );
  assert.ok(storageStart > 0 && storageStart < abuseStart);
  const storage = provisioning.slice(storageStart, abuseStart);
  assert.match(
    storage,
    /\): Promise<ProtectedStorage \| null> \{\n {2}const binding = readProjectBinding\(environment\);\n {2}if \(binding === null\) \{\n {4}return null;\n {2}\}\n {2}const admin = create\(binding\.url, binding\.adminKey, clientOptions\(\)\);\n {2}return Object\.freeze\(\{\n {4}store: async /,
  );
  assert.deepEqual(
    [...storage.matchAll(/^ {4}(\w+): async /gm)].map((match) => match[1]),
    ["store", "signedUrl"],
  );
  assert.equal(
    storage.match(/await admin\.storage\n\s+\.from\(PROTECTED_BUCKET\)\n/g)
      ?.length,
    2,
  );
  assert.equal(storage.match(/\.from\(/g).length, 2);
  // The two storage client calls and the signed-object URL prefix.
  assert.equal(storage.match(/\bstorage\b/g).length, 3);
  assert.equal(
    storage.split(
      "const prefix = `${binding.url}/storage/v1/object/sign/${PROTECTED_BUCKET}/${path}?token=`;",
    ).length,
    2,
  );
  assert.equal(
    storage.match(
      /\.upload\(path, bytes, \{\n\s+contentType: type,\n\s+upsert: false,\n\s+cacheControl: "0",\n\s+\}\);/g,
    )?.length,
    1,
  );
  assert.equal(
    storage.match(/\.createSignedUrl\(\n\s+path,\n\s+SIGNED_URL_SECONDS,\n/g)
      ?.length,
    1,
  );
  assert.equal(
    storage.match(/const path = objectPathOf\(resourceId\);/g).length,
    2,
  );
  assert.equal(storage.match(/\bpath\b/g).length, 9);
  assert.doesNotMatch(
    storage,
    /\.rpc\(|\.from\("|\.insert\(|\.update\(|\.upsert\(|\.delete\(|\.remove\(|\.list\(|\.download\(|\.move\(|\.copy\(|getPublicUrl|createSignedUrls|createSignedUploadUrl|uploadToSignedUrl|upsert: true|auth\.admin|return admin\b|admin[,;)]|process\.env|\.\.\./,
  );
  assert.match(
    provisioning,
    /^const SIGNED_SUFFIX = \/\^\[A-Za-z0-9\._-\]\+\(\?:&download=\)\?\$\/;$/m,
  );
  // MVP-001 S3 part 2: the AI suggestion recording port is built the same
  // way, sits in its own section before the storage port, offers exactly its
  // one operation, checks every argument before the one literal call under a
  // deadline, reads the answer strictly, and reads or writes no table and
  // calls nothing else.
  const recorderStart = provisioning.indexOf(
    "export async function createAiSuggestionRecorder(",
  );
  assert.ok(recorderStart > 0 && recorderStart < storageStart);
  // MVP-001 S7: the payment recording port is built the same way, sits in
  // its own section before the AI suggestion recording port, offers exactly
  // its three calls, checks every argument before each literal call under a
  // deadline, reads each answer strictly, and reads or writes no table, Auth
  // account or payment row directly and calls nothing else.
  const paymentStart = provisioning.indexOf(
    "export async function createPaymentRecorder(",
  );
  // MVP-001 S9: the media recording port sits in its own section between the
  // payment recording port and the AI suggestion recording port, pinned the
  // same way below.
  const mediaStart = provisioning.indexOf(
    "export async function createMediaRecorder(",
  );
  // MVP-001 S10: the notification recording port sits in its own section
  // between the media recording port and the AI suggestion recording port,
  // pinned the same way below.
  const notificationStart = provisioning.indexOf(
    "export async function createNotificationRecorder(",
  );
  assert.ok(paymentStart > 0 && paymentStart < mediaStart);
  assert.ok(mediaStart < notificationStart);
  assert.ok(notificationStart < recorderStart);
  const payment = provisioning.slice(paymentStart, mediaStart);
  assert.match(
    payment,
    /\): Promise<PaymentRecorder \| null> \{\n {2}const binding = readProjectBinding\(environment\);\n {2}if \(binding === null\) \{\n {4}return null;\n {2}\}\n {2}const admin = create\(binding\.url, binding\.adminKey, clientOptions\(\)\);\n {2}return Object\.freeze\(\{\n {4}jobContext: async /,
  );
  assert.deepEqual(
    [...payment.matchAll(/^ {4}(\w+): async /gm)].map((match) => match[1]),
    // DEV-001 (saved card at booking): and the customer lookup.
    ["jobContext", "checkoutCustomer", "recordOperation", "recordEvent"],
  );
  assert.equal(payment.match(/\.rpc\(/g).length, 4);
  assert.equal(
    payment.match(
      /\.abortSignal\(AbortSignal\.timeout\(PAYMENT_CALL_DEADLINE_MS\)\)/g,
    ).length,
    4,
  );
  assert.match(provisioning, /^const PAYMENT_CALL_DEADLINE_MS = 10_000;$/m);
  assert.match(
    payment,
    /return error === null \? recordOutcomeOf\(data\) : "unknown";/,
  );
  assert.match(
    payment,
    /return error === null \? eventAnswerOf\(data\) : UNKNOWN_EVENT;/,
  );
  assert.doesNotMatch(
    payment,
    /\.from\(|\.storage\b|\.insert\(|\.update\(|\.upsert\(|\.delete\(|auth\.admin|payment_transactions|ledger_entries|external_event_receipts|reconciliation_exceptions|audit_events|return admin\b|admin[,;)]|process\.env|\.\.\./,
  );
  // MVP-001 S9: the media recording port, exactly as the payment recording
  // port: built the same way, offering exactly its three calls, checking
  // every argument before each literal call under a deadline, reading each
  // answer strictly, and reading or writing no table, Auth account, Media
  // Room or Consultation row directly and calling nothing else.
  const media = provisioning.slice(mediaStart, notificationStart);
  assert.match(
    media,
    /\): Promise<MediaRecorder \| null> \{\n {2}const binding = readProjectBinding\(environment\);\n {2}if \(binding === null\) \{\n {4}return null;\n {2}\}\n {2}const admin = create\(binding\.url, binding\.adminKey, clientOptions\(\)\);\n {2}return Object\.freeze\(\{\n {4}jobContext: async /,
  );
  assert.deepEqual(
    [...media.matchAll(/^ {4}(\w+): async /gm)].map((match) => match[1]),
    ["jobContext", "recordOperation", "recordEvent"],
  );
  assert.equal(media.match(/\.rpc\(/g).length, 3);
  assert.equal(
    media.match(
      /\.abortSignal\(AbortSignal\.timeout\(MEDIA_CALL_DEADLINE_MS\)\)/g,
    ).length,
    3,
  );
  assert.match(provisioning, /^const MEDIA_CALL_DEADLINE_MS = 10_000;$/m);
  assert.match(
    media,
    /return error === null \? mediaRecordOutcomeOf\(data\) : "unknown";/,
  );
  assert.match(
    media,
    /return error === null \? mediaEventAnswerOf\(data\) : UNKNOWN_MEDIA_EVENT;/,
  );
  assert.doesNotMatch(
    media,
    /\.from\(|\.storage\b|\.insert\(|\.update\(|\.upsert\(|\.delete\(|auth\.admin|media_rooms|media_sessions|session_participation_records|consultations|external_event_receipts|reconciliation_exceptions|audit_events|return admin\b|admin[,;)]|process\.env|\.\.\./,
  );
  // MVP-001 S10: the notification recording port, exactly as the media
  // recording port: built the same way, offering exactly its three calls,
  // checking every argument before each literal call under a deadline, reading
  // each answer strictly, and reading or writing no table, Auth account,
  // Notification or business row directly and calling nothing else (the
  // recipient's address comes only from notification_job_context).
  const notification = provisioning.slice(notificationStart, recorderStart);
  assert.match(
    notification,
    /\): Promise<NotificationRecorder \| null> \{\n {2}const binding = readProjectBinding\(environment\);\n {2}if \(binding === null\) \{\n {4}return null;\n {2}\}\n {2}const admin = create\(binding\.url, binding\.adminKey, clientOptions\(\)\);\n {2}return Object\.freeze\(\{\n {4}jobContext: async /,
  );
  // DEV-001 release 6 staging fixes (F18) re-pin: and the refund email
  // details (notification_refund_email), the same literal form // DEV-001
  assert.deepEqual(
    [...notification.matchAll(/^ {4}(\w+): async /gm)].map((match) => match[1]),
    // DEV-001 release 6 staging fixes (P4) re-pin: and the reminder email
    // details (notification_reminder_email), the same literal form // DEV-001
    // DEV-001 release 6 staging fixes (final retest L5) re-pin: and the
    // expired Request's email details (notification_request_expired_email),
    // the same literal form // DEV-001
    [
      "jobContext",
      "refundEmail",
      "requestExpiredEmail",
      "reminderEmail",
      "recordAttempt",
      "recordEvent",
    ],
  );
  assert.equal(notification.match(/\.rpc\(/g).length, 6);
  assert.equal(
    notification.match(
      /\.abortSignal\(AbortSignal\.timeout\(NOTIFICATION_CALL_DEADLINE_MS\)\)/g,
    ).length,
    6,
  );
  assert.match(
    provisioning,
    /^const NOTIFICATION_CALL_DEADLINE_MS = 10_000;$/m,
  );
  assert.match(
    notification,
    /return error === null \? notificationRecordOutcomeOf\(data\) : "unknown";/,
  );
  assert.doesNotMatch(
    notification,
    /\.from\(|\.storage\b|\.insert\(|\.update\(|\.upsert\(|\.delete\(|auth\.admin|auth\.users|notifications\b|notification_attempts|external_event_receipts|reconciliation_exceptions|audit_events|return admin\b|admin[,;)]|process\.env|\.\.\./,
  );
  const recorder = provisioning.slice(recorderStart, storageStart);
  assert.match(
    recorder,
    /\): Promise<SuggestionRecorder \| null> \{\n {2}const binding = readProjectBinding\(environment\);\n {2}if \(binding === null\) \{\n {4}return null;\n {2}\}\n {2}const admin = create\(binding\.url, binding\.adminKey, clientOptions\(\)\);\n {2}return Object\.freeze\(\{\n {4}record: async \(input\) => \{\n {6}try \{\n {8}if \(!isRecordInput\(input\)\) \{\n {10}return UNKNOWN_RECORD;\n {8}\}\n/,
  );
  assert.deepEqual(
    [...recorder.matchAll(/^ {4}(\w+): async /gm)].map((match) => match[1]),
    ["record"],
  );
  assert.equal(recorder.match(/\.rpc\(/g).length, 1);
  assert.equal(
    recorder.match(
      /\.abortSignal\(AbortSignal\.timeout\(AI_RECORD_DEADLINE_MS\)\)/g,
    ).length,
    1,
  );
  assert.match(
    recorder,
    /return error === null \? recordAnswerOf\(data\) : UNKNOWN_RECORD;/,
  );
  assert.match(provisioning, /^const AI_RECORD_DEADLINE_MS = 5000;$/m);
  assert.doesNotMatch(
    recorder,
    /\.from\(|\.storage\b|\.insert\(|\.update\(|\.upsert\(|\.delete\(|auth\.admin|ai_suggestions|jurisdiction_assessments|audit_events|intakes|return admin\b|admin[,;)]|process\.env|\.\.\./,
  );
}

// The exact export list: the original three, the one narrow quota
// capability, the one narrow P3-002 attorney-applicant capability, the
// P3-003 binding check (a boolean only, building no client), the two
// narrow P3-003 professional and staff verification capabilities, and the
// one narrow MVP-001 S2 operational job worker capability, and no
// re-export, default export, or wildcard.
function assertPrivilegedExports(provisioning) {
  assert.deepEqual(
    [
      ...provisioning.matchAll(
        /^export (?:async function|function|const|type) (\w+)/gm,
      ),
    ].map((match) => match[1]),
    [
      "RegistrationEnvironment",
      "createRegistrationProvisioning",
      "createConfirmationDispatch",
      "hasPrivilegedProjectBinding",
      // The reviewed Staging access gate design (P2-925, DEV-001): the one
      // narrow deployment identity capability.
      "createDeploymentIdentityPort",
      // MVP-001 S7: the one narrow payment recording capability.
      "createPaymentRecorder",
      // MVP-001 S9: the one narrow media recording capability.
      "createMediaRecorder",
      // MVP-001 S10: the one narrow notification recording capability.
      "createNotificationRecorder",
      // MVP-001 S3 part 2: the one narrow AI suggestion recording capability.
      "createAiSuggestionRecorder",
      // MVP-001 S3: the one narrow protected storage capability.
      "createProtectedStoragePort",
      // MVP-001 S2: the one narrow authentication-abuse decision capability.
      "createAuthenticationAbusePort",
      "createJobWorkerPort",
      "createAttorneyProfessionalProvisioning",
      "createStaffVerificationProvisioning",
      "createAttorneyApplicantProvisioning",
      // DEV-001 release 6 pass 18g: the one narrow public read site key
      // capability and the one narrow recovery arm capability (with its
      // answer type).
      "createPublicReadSiteKeyPort",
      "RecoveryArmAnswer",
      "createRecoveryArmPort",
      "decideQuotaRpc",
    ],
  );
  // MVP-001 S9: fourteen with the media recording capability. MVP-001 S10:
  // fifteen with the notification recording capability. The reviewed Staging
  // access gate design (P2-925, DEV-001): sixteen with the deployment
  // identity capability. DEV-001 release 6 pass 18g: nineteen with the
  // public read site key and recovery arm capabilities and the arm answer
  // type.
  assert.equal(provisioning.match(/\bexport\b/g).length, 19); // DEV-001
  // The binding check returns only whether a binding exists.
  assert.match(
    provisioning,
    /export function hasPrivilegedProjectBinding\(\n {2}environment: RegistrationEnvironment = runtimeEnvironment\(\),\n\): boolean \{\n {2}return readProjectBinding\(environment\) !== null;\n\}/,
  );
}

test("36a. DEV-001 release 4: the registration feedback panel and the resend request claim nothing, post only the email address, and wait 60 seconds between requests in the browser", () => {
  const file = "src/presentation/registration-feedback.tsx";
  const source = read(file);
  const code = codeOf(source);
  assert.match(source, /^"use client";\n/);
  assert.deepEqual(importsOf(source), [
    "react",
    "../application/client-registration.ts",
    // DEV-001 release 4 (pass 15c): the booking continuation's own checks.
    "../application/sign-in-continuation.ts",
    "./design-system.tsx",
  ]);
  assert.deepEqual(
    [...code.matchAll(/^export (?:const|function) (\w+)/gm)].map((m) => m[1]),
    ["RESEND_COOLDOWN_SECONDS", "ResendConfirmation", "RegistrationSent"],
  );
  assert.match(code, /\nexport const RESEND_COOLDOWN_SECONDS = 60;\n/);
  // The one form posts only the email address: typed, or the address this
  // browser just submitted as its one hidden field.
  assert.equal(code.match(/<form\b[^>]*>/g).length, 1);
  assert.deepEqual(
    [
      ...code
        .replace(/<Icon name="(?:check|error)" \/>/g, "")
        .matchAll(/\bname="([^"]+)"/g),
    ].map((m) => m[1]),
    ["email", "email"],
  );
  assert.ok(
    code.includes('<input type="hidden" name="email" value={email} />'),
  );
  assert.equal(code.match(/\bvalue=/g).length, 1);
  // The server action is the page's; the browser keeps only the wait.
  assert.match(
    code,
    /const next = await action\(previous, formData\);\n {6}if \(next\.status === "requested"\) \{\n {8}setReadyAt\(Date\.now\(\) \+ RESEND_COOLDOWN_SECONDS \* 1000\);\n {6}\}\n {6}return next;/,
  );
  assert.match(
    code,
    /disabled=\{pending \|\| wait > 0\}\n {10}aria-busy=\{pending \? true : undefined\}/,
  );
  assert.doesNotMatch(
    code,
    /\bstyle=|dangerouslySetInnerHTML|innerHTML|\bfetch\s*\(|localStorage|sessionStorage|document\.cookie|indexedDB|\beval\b|infrastructure|preventDefault|formData\.get/,
  );
  // The panel focuses its heading once, on arrival (a module-level ref).
  assert.match(
    code,
    /\nfunction focusOnArrival\(node: HTMLHeadingElement \| null\): void \{\n {2}if \(node !== null\) \{\n {4}node\.focus\(\{ preventScroll: true \}\);\n {4}node\.scrollIntoView\(\{ block: "start" \}\);\n {2}\}\n\}\n/,
  );
  assert.ok(
    code.includes(
      '<h1 className="h2" id={titleId} tabIndex={-1} ref={focusOnArrival}>',
    ),
  );
  // Every sentence holds whether or not an account exists, is waiting for
  // confirmation, or was sent anything; the resend answers are the two
  // fixed texts.
  const flat = code.replace(/\s+/g, " ");
  for (const piece of [
    "can be used for a new Rosuno account, an email with a confirmation link will arrive there.",
    "If this address is waiting for confirmation, a new email with a confirmation link will be sent to it. It can take a few minutes to arrive.",
    "Another email can&apos;t be requested right now. Please try again later.",
  ]) {
    assert.equal(flat.split(piece).length, 2, piece);
  }
  assert.doesNotMatch(
    flat,
    /\b(?:created|success|welcome|verified|signed in)\b|has been sent|was sent|we(?:'|’|&apos;)ve sent|\bexists?\b/i,
  );
  // The fixed links: sign-in (the attorney entry continuing to its
  // application) and the recovery request.
  assert.deepEqual(
    [...code.matchAll(/\bhref="([^"]+)"/g)].map((m) => m[1]),
    ["/forgot-password"],
  );
  // DEV-001 release 4 (pass 15c): the client's sign-in link keeps the
  // checked booking continuation (signInPathWith rebuilds it; the plain
  // sign-in page without one), and with one the panel offers to continue
  // the request once confirmed: the selection page's own path, rebuilt from
  // the checked parts again (never on the attorney entry).
  assert.ok(
    flat.includes(
      'href={ attorney ? "/sign-in?continuation=%2Fattorney%2Fapply" : signInPathWith(continuation) }',
    ),
  );
  assert.ok(
    code.includes(
      "  const resume = attorney ? null : selectionContinuationOf(continuation);\n",
    ),
  );
  assert.ok(
    flat.includes(
      '{resume === null ? null : ( <div className="rz-auth-sent__resume"> <a className="btn btn-ink" href={resume}> I’ve confirmed — continue my request </a> </div> )}',
    ),
  );
  assert.equal(code.match(/\bhref=\{/g).length, 2);
  assert.doesNotMatch(
    source,
    /\b(?:demo|fake|mock|sample|dummy|lorem|ipsum|todo|fixme)\b|@[a-z0-9-]+\.[a-z]{2,}|WCAG|certif/i,
  );
});

test("37. the privileged module stays server-only, and no public signUp or enrollment path exists", () => {
  const scope = [
    "app/sign-up/page.tsx",
    "app/sign-up/actions.ts",
    "app/auth/confirm/route.ts",
    "src/application/client-registration.ts",
    "src/infrastructure/identity/registration-provisioning.ts",
    "src/infrastructure/identity/client-principal-source.ts",
  ];
  const sources = [...filesIn("app/"), ...filesIn("src/")].filter((file) =>
    /\.tsx?$/.test(file),
  );
  for (const file of scope) {
    assert.ok(sources.includes(file), file);
  }
  const codes = new Map(sources.map((file) => [file, codeOf(read(file))]));
  // The reviewed Staging access gate design (P2-925, DEV-001): the gate's one
  // removal is exactly the Authorization request header after its check, never a row or an account.
  const GATE = "src/infrastructure/environment/staging-access-gate.ts";
  const HEADER_REMOVAL = '\n  request.headers.delete("authorization");\n';
  assert.equal(codes.get(GATE).split(HEADER_REMOVAL).length, 2);
  for (const file of sources) {
    const code =
      file === GATE
        ? codes.get(file).replace(HEADER_REMOVAL, "\n")
        : codes.get(file);
    // No public signUp, magic-link, or OTP-creation path. The only RPC is the
    // quota decision, and the only code exchange is the P2-008 recovery
    // exception, both checked below.
    assert.doesNotMatch(
      code,
      /\.signUp\(|signInWithOtp|generateLink|inviteUserByEmail|listUsers|updateUserById|deleteUser|\.upsert\(|\.delete\(/,
      file,
    );
    // The privileged inputs are named only in the server-only module, and no
    // privileged name is ever public.
    if (file !== "src/infrastructure/identity/registration-provisioning.ts") {
      assert.doesNotMatch(
        code,
        /ROSUNO_SUPABASE_ADMIN_KEY|ROSUNO_SUPABASE_EXPECTED_PROJECT_REF|service_role|sb_secret_|createClient\b/,
        file,
      );
    }
    assert.doesNotMatch(
      code,
      /NEXT_PUBLIC_ROSUNO|NEXT_PUBLIC_\w*(?:ADMIN|SECRET|SERVICE)/,
      file,
    );
    // Only the two server entry points, the server-only P3-002 attorney
    // application adapter, the server-only P3-003 professional and staff
    // verification adapters, and (MVP-001 S2) the server-only operational job
    // worker adapter load the privileged module, and no client module
    // reaches it.
    const imports = importsOf(read(file));
    if (
      imports.some((specifier) =>
        specifier.endsWith("registration-provisioning.ts"),
      )
    ) {
      assert.ok(
        [
          "app/sign-up/actions.ts",
          "app/auth/confirm/route.ts",
          "src/infrastructure/identity/attorney-application-provisioning.ts",
          "src/infrastructure/professional/attorney-professional-adapter.ts",
          "src/infrastructure/staff/staff-verification-adapter.ts",
          "src/infrastructure/jobs/job-worker-adapter.ts",
          // MVP-001 S2: the server-only authentication-abuse control.
          "src/infrastructure/identity/authentication-abuse-control.ts",
          // MVP-001 S3: the server-only protected resource adapter, which
          // only bounds the storage port in time.
          "src/infrastructure/resources/protected-resource-adapter.ts",
          // MVP-001 S3 part 2: the server-only AI suggestion sources, which
          // only bound the recording port in time.
          "src/infrastructure/client/intake-suggestion-adapter.ts",
          // MVP-001 S7: the server-only payment job wiring and the
          // server-only Stripe webhook adapter, which only hand the payment
          // recording port to the payment handlers and the event recording.
          "src/infrastructure/payments/payment-jobs.ts",
          "src/infrastructure/payments/stripe-webhook.ts",
          // MVP-001 S9: the server-only media job wiring and the server-only
          // Daily webhook adapter, which only hand the media recording port to
          // the media handlers and the event recording.
          "src/infrastructure/media/media-jobs.ts",
          "src/infrastructure/media/daily-webhook.ts",
          // MVP-001 S10: the server-only notification job wiring and the
          // server-only Resend webhook adapter, which only hand the
          // notification recording port to the notification handler and the
          // event recording.
          "src/infrastructure/notifications/notification-jobs.ts",
          "src/infrastructure/notifications/resend-webhook.ts",
          // The reviewed Staging access gate design (P2-925, DEV-001): the
          // server-only gate, which only reads the deployment identity
          // through the one identity port, bounded in time.
          "src/infrastructure/environment/staging-access-gate.ts",
          // DEV-001 release 6 pass 18g (owner decisions #54, #55 and #57):
          // the server-only recovery delivery, which only arms an email
          // check or a replacement grant with a hash through the recovery
          // arm port, and the server-only public read identity, which only
          // reads the database's site key through the site key port.
          "src/infrastructure/staff/recovery-delivery.ts",
          "src/infrastructure/discovery/public-read-identity.ts",
        ].includes(file),
        file,
      );
    }
    // Only the sign-up action loads the abuse-control adapter.
    if (
      imports.some((specifier) =>
        specifier.endsWith("registration-abuse-control.ts"),
      )
    ) {
      assert.equal(file, "app/sign-up/actions.ts");
    }
    if (/["']use client["']/.test(read(file))) {
      assert.ok(
        imports.every((specifier) => !/infrastructure/.test(specifier)),
        file,
      );
    }
  }
  const provisioning = codeOf(
    read("src/infrastructure/identity/registration-provisioning.ts"),
  );
  assert.deepEqual(
    importsOf(read("src/infrastructure/identity/registration-provisioning.ts")),
    [
      "@supabase/supabase-js",
      // MVP-001 S3 part 2: the recording port's type, its argument check,
      // and its strict answer reader.
      "../../application/ai-suggestion.ts",
      "../../application/attorney-application.ts",
      "../../application/attorney-professional.ts",
      // MVP-001 S2: the authentication-abuse port's type, its argument
      // checks, and its strict answer readers.
      "../../application/authentication-abuse-control.ts",
      "../../application/client-registration.ts",
      // MVP-001 S2: the worker port's type and its strict answer readers.
      "../../application/job-worker.ts",
      // MVP-001 S9: the media recording port's type, its argument checks,
      // and its strict answer readers.
      "../../application/media-provider.ts",
      // MVP-001 S10: the notification recording port's type, its argument
      // checks, and its strict answer readers.
      "../../application/notifications.ts",
      // MVP-001 S7: the payment recording port's type, its argument checks,
      // and its strict answer readers.
      "../../application/payments.ts",
      "../../application/policy-selection.ts",
      "../../application/professional-records.ts",
      // MVP-001 S3: the storage port's type, its path derivation, the bucket,
      // the byte ceiling, the content-type check, and the URL lifetime.
      "../../application/protected-resources.ts",
      "../../application/staff-verification.ts",
      // DEV-001: the registration path hint's one fixed user-metadata key.
      "../../application/workspace-routing.ts",
    ],
  );
  assertPrivilegedExports(provisioning);
  assertQuotaRpcContract(codes);
  // Representative forbidden variants fail the same RPC and export checks.
  const adapter = "src/infrastructure/identity/registration-abuse-control.ts";
  const action = "app/sign-up/actions.ts";
  const call = 'await admin\n    .rpc("registration_quota_decide", {';
  assert.ok(provisioning.includes(call));
  const variant = (file, edit) =>
    new Map([...codes, [file, edit(codes.get(file))]]);
  const forbiddenRpc = {
    "second quota call in the adapter": variant(
      adapter,
      (code) =>
        `${code}\nconst again = (client) => client.rpc("registration_quota_decide", {});\n`,
    ),
    "quota call in the action": variant(
      action,
      (code) => `${code}\nawait admin.rpc("registration_quota_decide", {});\n`,
    ),
    "computed rpc access": variant(PRIVILEGED_MODULE, (code) =>
      code.replace(call, 'await admin["rpc"]("registration_quota_decide", {'),
    ),
    "destructured rpc access": variant(PRIVILEGED_MODULE, (code) =>
      code.replace(
        "const { data, error } = await admin",
        "const { rpc } = admin;\n  const { data, error } = await admin",
      ),
    ),
    "dynamic rpc target": variant(PRIVILEGED_MODULE, (code) =>
      code.replace('.rpc("registration_quota_decide", {', ".rpc(target, {"),
    ),
    "publishable key client": variant(PRIVILEGED_MODULE, (code) =>
      code.replace(
        "const admin = create(binding.url, binding.adminKey, clientOptions());\n  const { data",
        "const admin = create(binding.url, binding.publishableKey, clientOptions());\n  const { data",
      ),
    ),
    "unvalidated digest": variant(PRIVILEGED_MODULE, (code) =>
      code.replace("    !isDigest(digests.identity) ||\n", ""),
    ),
    "caller-supplied argument": variant(PRIVILEGED_MODULE, (code) =>
      code.replace(
        "      global_max: maxima.globalPerHour,\n",
        "      global_max: maxima.globalPerHour,\n      ...maxima,\n",
      ),
    ),
    "client returned": variant(PRIVILEGED_MODULE, (code) =>
      code.replace(
        "return error === null ? data : undefined;\n}\n",
        "return admin;\n}\n",
      ),
    ),
    // MVP-001 S2 (PS-A4): the abuse decision calls are pinned the same way.
    "abuse call in the control adapter": variant(
      "src/infrastructure/identity/authentication-abuse-control.ts",
      (code) =>
        `${code}\nconst again = (admin) => admin.rpc("authentication_abuse_reserve", {});\n`,
    ),
    "dynamic abuse rpc target": variant(PRIVILEGED_MODULE, (code) =>
      code.replace('.rpc("authentication_abuse_reserve", {', ".rpc(target, {"),
    ),
    "extra abuse argument": variant(PRIVILEGED_MODULE, (code) =>
      code.replace(
        "            p_failure_kind: failure,\n",
        "            p_failure_kind: failure,\n            p_window_seconds: 900,\n",
      ),
    ),
    "abuse call without a deadline": variant(PRIVILEGED_MODULE, (code) =>
      code.replace(
        "            p_auth_user_id: accountId,\n          })\n          .abortSignal(AbortSignal.timeout(ABUSE_CALL_DEADLINE_MS));",
        "            p_auth_user_id: accountId,\n          });",
      ),
    ),
    // MVP-001 S3: the storage port and the resource functions.
    "storage replacing an object": variant(PRIVILEGED_MODULE, (code) =>
      code.replace("upsert: false,", "upsert: true,"),
    ),
    "storage removal": variant(PRIVILEGED_MODULE, (code) =>
      code.replace(
        "        return error === null && data?.path === path;",
        "        await admin.storage.from(PROTECTED_BUCKET).remove([path]);\n        return error === null && data?.path === path;",
      ),
    ),
    "storage listing": variant(PRIVILEGED_MODULE, (code) =>
      code.replace(
        "        const url = data?.signedUrl;",
        "        await admin.storage.from(PROTECTED_BUCKET).list();\n        const url = data?.signedUrl;",
      ),
    ),
    "caller-chosen object path": variant(PRIVILEGED_MODULE, (code) =>
      code.replace(
        "        const path = objectPathOf(resourceId);",
        "        const path = resourceId;",
      ),
    ),
    "longer signed lifetime": variant(PRIVILEGED_MODULE, (code) =>
      code.replace("            SIGNED_URL_SECONDS,\n", "            3600,\n"),
    ),
    "another bucket": variant(PRIVILEGED_MODULE, (code) =>
      code.replace(
        "        const { data, error } = await admin.storage\n          .from(PROTECTED_BUCKET)\n          .upload(",
        '        const { data, error } = await admin.storage\n          .from("public-files")\n          .upload(',
      ),
    ),
    "resource function through a privileged client": variant(
      PRIVILEGED_MODULE,
      (code) =>
        `${code}\nconst again = (admin) => admin.rpc("resource_authorize_access", {});\n`,
    ),
    "second resource call in the adapter": variant(
      PROTECTED_RESOURCE_ADAPTER,
      (code) =>
        `${code}\nconst again = (client) => client.rpc("resource_finalize_upload", {});\n`,
    ),
    "resource call in an action": variant(
      "app/client/actions.ts",
      (code) =>
        `${code}\nconst again = (client) => client.rpc("resource_begin_voice_memo", {});\n`,
    ),
    // MVP-001 S3 part 2: the AI suggestion recording call is pinned the same
    // way, and the client's decision calls stay in the client adapter.
    "AI recording through the request client": variant(
      CLIENT_INTAKE_ADAPTER,
      (code) =>
        `${code}\nconst again = (client) => client.rpc("ai_record_intake_suggestion", {});\n`,
    ),
    "AI recording in the suggestion sources": variant(
      "src/infrastructure/client/intake-suggestion-adapter.ts",
      (code) =>
        `${code}\nconst again = (admin) => admin.rpc("ai_record_intake_suggestion", {});\n`,
    ),
    "AI recording in an action": variant(
      "app/client/actions.ts",
      (code) =>
        `${code}\nconst again = (admin) => admin.rpc("ai_record_intake_suggestion", {});\n`,
    ),
    "dynamic AI recording target": variant(PRIVILEGED_MODULE, (code) =>
      code.replace('.rpc("ai_record_intake_suggestion", {', ".rpc(target, {"),
    ),
    "extra AI recording argument": variant(PRIVILEGED_MODULE, (code) =>
      code.replace(
        "            p_generated_at: input.generatedAt,\n",
        "            p_generated_at: input.generatedAt,\n            p_presented_at: input.generatedAt,\n",
      ),
    ),
    "AI recording without a deadline": variant(PRIVILEGED_MODULE, (code) =>
      code.replace(
        "          })\n          .abortSignal(AbortSignal.timeout(AI_RECORD_DEADLINE_MS));",
        "          });",
      ),
    ),
    "second confirmation call elsewhere": variant(
      "app/client/actions.ts",
      (code) =>
        `${code}\nconst again = (client) => client.rpc("client_confirm_ai_suggestion", {});\n`,
    ),
    "review call outside the staff adapter": variant(
      "app/staff/actions.ts",
      (code) =>
        `${code}\nconst again = (client) => client.rpc("staff_review_jurisdiction_assessment", {});\n`,
    ),
  };
  for (const [name, codesVariant] of Object.entries(forbiddenRpc)) {
    assert.notDeepEqual(codesVariant, codes, name);
    assert.throws(
      () => assertQuotaRpcContract(codesVariant),
      assert.AssertionError,
      name,
    );
  }
  const forbiddenExports = {
    "client export": `${provisioning}\nexport const quotaClient = createClient;\n`,
    "binding re-export": `${provisioning}\nexport { readProjectBinding };\n`,
    "default export": `${provisioning}\nexport default decideQuotaRpc;\n`,
    "generic capability name": provisioning.replace(
      "export async function decideQuotaRpc(",
      "export async function rpc(",
    ),
    "generic attorney capability name": provisioning.replace(
      "export async function createAttorneyApplicantProvisioning(",
      "export async function createAdminClient(",
    ),
    // MVP-001 S3 part 2.
    "generic AI capability name": provisioning.replace(
      "export async function createAiSuggestionRecorder(",
      "export async function createAiClient(",
    ),
  };
  for (const [name, code] of Object.entries(forbiddenExports)) {
    assert.notEqual(code, provisioning, name);
    assert.throws(
      () => assertPrivilegedExports(code),
      assert.AssertionError,
      name,
    );
  }
  // P2-008 recovery exception: the only Auth code exchange anywhere in app/
  // or src/ is one direct, literal call in the server-owned recovery POST
  // action. Every mention of the method must be that exact call, so another
  // file, a second call, an alias, a destructured, computed, or optional
  // call, or another receiver or argument fails. Every other prohibition
  // above still applies to that action too.
  const recoveryAction = "app/reset-password/actions.ts";
  const recoveryExchange =
    /(?<![\w$.])client\.auth\.exchangeCodeForSession\(code\)/g;
  const assertRecoveryExchangeContract = (sourceCodes) => {
    for (const [file, code] of sourceCodes) {
      assert.equal(
        code.match(/exchangeCodeForSession/g)?.length ?? 0,
        file === recoveryAction ? 1 : 0,
        file,
      );
      assert.equal(
        code.match(recoveryExchange)?.length ?? 0,
        file === recoveryAction ? 1 : 0,
        file,
      );
    }
    assert.match(sourceCodes.get(recoveryAction), /^"use server";\n/);
  };
  assertRecoveryExchangeContract(codes);
  const exchange = "await client.auth.exchangeCodeForSession(code);";
  assert.ok(codes.get(recoveryAction).includes(exchange));
  const injected = (code) =>
    `${code}\nconst again = async (client, code) => {\n  ${exchange}\n};\n`;
  const exchangeVariant = (replacement) =>
    variant(recoveryAction, (code) => code.replace(exchange, replacement));
  const forbiddenExchange = {
    "exchange in the sign-in actions": variant(
      "app/sign-in/actions.ts",
      injected,
    ),
    "exchange in the confirmation route": variant(
      "app/auth/confirm/route.ts",
      injected,
    ),
    "exchange in the recovery request action": variant(
      "app/forgot-password/actions.ts",
      injected,
    ),
    "exchange in the recovery page": variant(
      "app/reset-password/page.tsx",
      injected,
    ),
    "exchange in the recovery application module": variant(
      "src/application/account-recovery.ts",
      injected,
    ),
    "exchange in the server session source": variant(
      "src/infrastructure/identity/server-session-source.ts",
      injected,
    ),
    "second exchange in the recovery action": exchangeVariant(
      `${exchange}\n      ${exchange}`,
    ),
    "second exchange elsewhere in the recovery action": variant(
      recoveryAction,
      injected,
    ),
    "computed exchange": exchangeVariant(
      'await client.auth["exchangeCodeForSession"](code);',
    ),
    "aliased exchange": exchangeVariant(
      "const exchangeCode = client.auth.exchangeCodeForSession;\n      await exchangeCode(code);",
    ),
    "destructured exchange": exchangeVariant(
      "const { exchangeCodeForSession } = client.auth;\n      await exchangeCodeForSession(code);",
    ),
    "optional exchange call": exchangeVariant(
      "await client.auth.exchangeCodeForSession?.(code);",
    ),
    "other receiver": exchangeVariant(
      "await admin.auth.exchangeCodeForSession(code);",
    ),
    "qualified receiver": exchangeVariant(
      "await this.client.auth.exchangeCodeForSession(code);",
    ),
    "other argument": exchangeVariant(
      "await client.auth.exchangeCodeForSession(submitted);",
    ),
    "extra argument": exchangeVariant(
      "await client.auth.exchangeCodeForSession(code, options);",
    ),
    "exchange outside a server action": variant(recoveryAction, (code) =>
      code.replace('"use server";\n', ""),
    ),
  };
  for (const [name, codesVariant] of Object.entries(forbiddenExchange)) {
    assert.notDeepEqual(codesVariant, codes, name);
    assert.throws(
      () => assertRecoveryExchangeContract(codesVariant),
      assert.AssertionError,
      name,
    );
  }
  assert.deepEqual(
    [...new Set(provisioning.match(/process\.env\.\w+/g))].sort(),
    [
      "process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
      "process.env.NEXT_PUBLIC_SUPABASE_URL",
      // MVP-001 D-9: the server environment class setting (PS-A2).
      "process.env.ROSUNO_ENVIRONMENT_CLASS",
      "process.env.ROSUNO_SUPABASE_ADMIN_KEY",
      "process.env.ROSUNO_SUPABASE_EXPECTED_PROJECT_REF",
    ],
  );
  assert.doesNotMatch(
    provisioning,
    /next\/headers|cookies|\bheaders\s*[:(]|Authorization|\bconsole\b|\bthrow\b/,
  );
  // Admin creation carries exactly the email, the password, and an
  // unconfirmed state: no role or redirect. DEV-001: and the registration
  // path hint as user metadata under its one fixed key (a routing hint that
  // confers nothing); never app metadata, a role or a redirect.
  assert.match(
    provisioning,
    /await admin\.auth\.admin\.createUser\(\{\n {8}email,\n {8}password,\n {8}email_confirm: false,\n {8}user_metadata: \{ \[REGISTRATION_PATH_KEY\]: registrationPath \},\n {6}\}\);/,
  );
  assert.equal(provisioning.match(/\.createUser\(/g).length, 1);
  assert.match(
    provisioning,
    /await publicClient\.auth\.resend\(\{\n {8}type: "signup",\n {8}email,\n {6}\}\);/,
  );
  assert.equal(provisioning.match(/user_metadata/g).length, 1);
  assert.doesNotMatch(
    provisioning,
    /app_metadata|redirectTo|emailRedirectTo|options:/,
  );
  // The application boundary stays provider-neutral and holds no state.
  const application = codeOf(read("src/application/client-registration.ts"));
  assert.deepEqual(importsOf(read("src/application/client-registration.ts")), [
    "./form-operation.ts",
    "./session.ts",
    // DEV-001: the registration path hint's reading (registrationPathOf).
    "./workspace-routing.ts",
  ]);
  assert.doesNotMatch(
    application,
    /\bimport\s*\(|\brequire\s*\(|next|react|supabase|postgres|\bprocess\b|\bconsole\b|\bfetch\s*\(|cookie|header|localStorage|globalThis|\bwindow\b|\bdocument\b|Math\.random|\bDate\b|\bjwt\b|access_?token/i,
  );
  assert.doesNotMatch(application, /^(?:let|var) /m);
  assert.doesNotMatch(
    application,
    /attorney|\bstaff\b|capabilit|permission|eligib|jurisdiction/i,
  );
  assert.doesNotMatch(application, /\\p\{Emoji\}(?!\\uFE0F)/);
});

test("38. registration navigation is fixed first-party links on the sign-in and home pages", () => {
  // MVP-001 S1 (D-1 corrected forward to the sign-in page): while account
  // creation was refused by design, sign-in offered no account-creation
  // link. DEV-001 pass 7 (PASS6-SPEC §4 row 28; P2-923 DECISION C opened
  // self-registration): the design's sign-up question links exactly one of
  // the two fixed sign-up entries, chosen by the fixed copy of the checked
  // continuation (src/presentation/sign-in-entry.ts); the recovery link is
  // the page's one literal address and the header's logo returns home.
  const signIn = codeOf(read("app/sign-in/page.tsx"));
  // DEV-001 release 4: the page's one other mention of the sign-up route is
  // its import of the registration's resend action (pinned in
  // tests/authentication-entry.test.mjs); it links no sign-up page itself.
  const resendImport =
    'import { resendConfirmation } from "../sign-up/actions.ts";';
  assert.equal(signIn.split(resendImport).length, 2);
  assert.doesNotMatch(
    signIn.replace(resendImport, ""),
    /\/sign-up|Create an account/,
  );
  assert.deepEqual(
    [...signIn.matchAll(/\bhref="([^"]*)"/g)].map((match) => match[1]),
    ["/forgot-password"],
  );
  const entry = codeOf(read("src/presentation/sign-in-entry.ts"));
  assert.deepEqual(
    [...entry.matchAll(/^ {2}switchHref: "([^"]*)",$/gm)].map(
      (match) => match[1],
    ),
    ["/sign-up", "/sign-up?path=attorney"],
  );
  // P2-923 (DECISION C) activated hosted self-registration, so the site
  // chrome's visitor header offers sign-up beside sign-in (DEV-001, the
  // owner's UI/UX design). The fixed confirmation-resume link and the help
  // and privacy entry points are fixed first-party links of the site chrome,
  // which the home page renders.
  const home = codeOf(read("app/(public)/page.tsx"));
  const chrome = codeOf(read("src/presentation/site-chrome.tsx"));
  assert.match(
    home,
    // DEV-001 pass 15c: the header's session from the shell view and, for a
    // signed-in request, the account standing (a staff member's header).
    /<SitePage session=\{await siteSessionFor\(view\)\} signOut=\{signOut\}>/,
  );
  assert.equal(chrome.match(/href="\/sign-up"/g).length, 1);
  assert.equal(chrome.match(/href="\/sign-in"/g).length, 1);
  assert.equal(
    chrome.match(
      /\{ href: "\/auth\/confirm", label: "Finish account confirmation" \}/g,
    ).length,
    1,
  );
  assert.equal(
    chrome.match(/\{ href: "\/help", label: "Help & FAQ" \}/g).length,
    1,
  );
  assert.equal(
    chrome.match(/\{ href: "\/privacy", label: "Privacy" \}/g).length,
    1,
  );
  // Links only on the home page; the chrome's one form is the sign-out action.
  assert.doesNotMatch(home, /<form\b/);
  assert.equal(chrome.match(/<form\b/g).length, 1);
  // The sign-up route is a page and its action, and nothing else. DEV-001
  // release 6 (pass 17c1) re-pin: and the page's client form (form.tsx).
  assert.deepEqual(filesIn("app/sign-up/"), [
    "app/sign-up/actions.ts",
    "app/sign-up/form.tsx",
    "app/sign-up/page.tsx",
  ]);
  assert.deepEqual(filesIn("app/auth/"), ["app/auth/confirm/route.ts"]);
});
