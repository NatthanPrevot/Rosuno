// DEV-001: the fee calculation preview follows the database's component
// arithmetic (percentage, one rounding mode, fixed amount, minimum, maximum).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  componentAmount,
  feeSetupOf,
  minorOfText,
  previewFees,
} from "../src/application/fee-preview.ts";

const component = (basisPoints, fixed = 0, min = null, max = null) => ({
  basisPoints: BigInt(basisPoints),
  fixedMinor: BigInt(fixed),
  minimumMinor: min === null ? null : BigInt(min),
  maximumMinor: max === null ? null : BigInt(max),
});

test("FEE-1: rounding modes, including half to even", () => {
  // 25 minor at 10% is 2.5.
  const c = component(1000);
  assert.equal(componentAmount(25n, c, "half_up"), 3n);
  assert.equal(componentAmount(25n, c, "down"), 2n);
  assert.equal(componentAmount(25n, c, "up"), 3n);
  assert.equal(componentAmount(25n, c, "half_even"), 2n);
  // 35 minor at 10% is 3.5.
  assert.equal(componentAmount(35n, c, "half_even"), 4n);
  // Not a half: ordinary rounding. 26 at 10% = 2.6; 24 = 2.4.
  assert.equal(componentAmount(26n, c, "half_even"), 3n);
  assert.equal(componentAmount(24n, c, "half_even"), 2n);
  assert.equal(componentAmount(20n, c, "up"), 2n);
});

test("FEE-2: fixed amount is added after rounding, then minimum and maximum", () => {
  const c = component(250, 50, 100, 2000);
  assert.equal(componentAmount(10000n, c, "half_up"), 300n);
  assert.equal(componentAmount(100n, c, "half_up"), 100n);
  assert.equal(componentAmount(10000000n, c, "half_up"), 2000n);
});

test("FEE-3: the preview totals", () => {
  const setup = {
    currency: "USD",
    rounding: "half_up",
    platform: component(1000),
    client: component(250, 50, 100, 2000),
    other: component(100),
  };
  const p = previewFees(setup, 10000n);
  assert.equal(p.platformFee, 1000n);
  assert.equal(p.clientFee, 300n);
  assert.equal(p.otherFee, 100n);
  assert.equal(p.clientTotal, 10400n);
  assert.equal(p.attorneyPayable, 9000n);
  assert.equal(p.rosunoFees, 1300n);
});

test("FEE-4: only a complete, well-formed fee version gives a setup", () => {
  const part = { basis_points: 100, fixed_minor: 0 };
  const ok = {
    currency_code: "USD",
    rounding: "half_up",
    platform_fee: part,
    client_fee: { ...part, minimum_minor: null, maximum_minor: 500 },
    other_required_fee: part,
  };
  assert.notEqual(feeSetupOf(ok), null);
  assert.equal(feeSetupOf({ ...ok, rounding: "nearest" }), null);
  assert.equal(feeSetupOf({ ...ok, currency_code: "usd" }), null);
  assert.equal(feeSetupOf({ ...ok, platform_fee: null }), null);
  assert.equal(
    feeSetupOf({ ...ok, client_fee: { ...part, maximum_minor: "5" } }),
    null,
  );
});

test("FEE-5: typed amounts become minor units without floating point", () => {
  assert.equal(minorOfText("92.50", 2), 9250n);
  assert.equal(minorOfText("100", 2), 10000n);
  assert.equal(minorOfText("100", 0), 100n);
  assert.equal(minorOfText("1.234", 2), null);
  assert.equal(minorOfText("-5", 2), null);
  assert.equal(minorOfText("", 2), null);
  assert.equal(minorOfText("abc", 2), null);
});

test("FEE-6: the preview is display only, offered on fee versions", () => {
  const page = readFileSync(
    new URL("../app/staff/policies/[version]/page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(page, /<TryAmounts/);
  assert.match(
    readFileSync(
      new URL("../src/presentation/try-amounts.tsx", import.meta.url),
      "utf8",
    ),
    /<FeePreview/,
  );
  const source = readFileSync(
    new URL("../src/presentation/fee-preview.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /fetch\(|rpc\(|action=/);
});
