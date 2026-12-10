// The fee calculation preview (DEV-001): what a fee policy version's
// components come to for a chosen listed price.
//
// Display only. This follows the database's own component arithmetic
// (percentage of the price, one rounding mode, then the fixed amount, then
// the minimum and maximum) in exact integer arithmetic; the database
// computes the amount that is actually charged and freezes it when a
// consultation is booked. A preview never creates, changes or approves
// anything.

export const ROUNDING_MODES = ["half_up", "down", "up", "half_even"] as const;
export type RoundingMode = (typeof ROUNDING_MODES)[number];

export type FeeComponent = {
  readonly basisPoints: bigint;
  readonly fixedMinor: bigint;
  readonly minimumMinor: bigint | null;
  readonly maximumMinor: bigint | null;
};

export type FeeSetup = {
  readonly currency: string;
  readonly rounding: RoundingMode;
  readonly platform: FeeComponent;
  readonly client: FeeComponent;
  readonly other: FeeComponent;
};

export type FeePreview = {
  readonly price: bigint;
  readonly platformFee: bigint;
  readonly clientFee: bigint;
  readonly otherFee: bigint;
  // What the client pays: the listed price plus the client-side fees.
  readonly clientTotal: bigint;
  // What the attorney receives: the listed price less the platform fee.
  readonly attorneyPayable: bigint;
  // The platform fee plus the client fee.
  readonly rosunoFees: bigint;
};

function whole(value: unknown): bigint | null {
  return typeof value === "number" && Number.isSafeInteger(value)
    ? BigInt(value)
    : null;
}

function componentOf(value: unknown): FeeComponent | null {
  if (value === null || typeof value !== "object") {
    return null;
  }
  const read = (key: string) =>
    Object.getOwnPropertyDescriptor(value, key)?.value;
  const basisPoints = whole(read("basis_points"));
  const fixedMinor = whole(read("fixed_minor"));
  if (basisPoints === null || fixedMinor === null) {
    return null;
  }
  const bound = (key: string): bigint | null | undefined => {
    const raw = read(key);
    return raw === null || raw === undefined ? null : (whole(raw) ?? undefined);
  };
  const minimumMinor = bound("minimum_minor");
  const maximumMinor = bound("maximum_minor");
  if (minimumMinor === undefined || maximumMinor === undefined) {
    return null;
  }
  return { basisPoints, fixedMinor, minimumMinor, maximumMinor };
}

// The setup a stored fee version describes, or null when anything is missing
// or malformed (nothing is guessed).
export function feeSetupOf(
  parameters: Readonly<Record<string, unknown>>,
): FeeSetup | null {
  const read = (key: string) =>
    Object.getOwnPropertyDescriptor(parameters, key)?.value;
  const currency = read("currency_code");
  const rounding = read("rounding");
  const platform = componentOf(read("platform_fee"));
  const client = componentOf(read("client_fee"));
  const other = componentOf(read("other_required_fee"));
  if (
    typeof currency !== "string" ||
    !/^[A-Z]{3}$/.test(currency) ||
    typeof rounding !== "string" ||
    !(ROUNDING_MODES as readonly string[]).includes(rounding) ||
    platform === null ||
    client === null ||
    other === null
  ) {
    return null;
  }
  return {
    currency,
    rounding: rounding as RoundingMode,
    platform,
    client,
    other,
  };
}

export function componentAmount(
  price: bigint,
  component: FeeComponent,
  rounding: RoundingMode,
): bigint {
  const product = price * component.basisPoints;
  const floor = product / 10000n;
  const remainder = product % 10000n;
  let rounded: bigint;
  switch (rounding) {
    case "down":
      rounded = floor;
      break;
    case "up":
      rounded = remainder === 0n ? floor : floor + 1n;
      break;
    case "half_up":
      rounded = remainder * 2n >= 10000n ? floor + 1n : floor;
      break;
    case "half_even":
      rounded =
        remainder * 2n > 10000n
          ? floor + 1n
          : remainder * 2n < 10000n
            ? floor
            : floor % 2n === 0n
              ? floor
              : floor + 1n;
      break;
  }
  let amount = rounded + component.fixedMinor;
  if (component.minimumMinor !== null && amount < component.minimumMinor) {
    amount = component.minimumMinor;
  }
  if (component.maximumMinor !== null && amount > component.maximumMinor) {
    amount = component.maximumMinor;
  }
  return amount;
}

export function previewFees(setup: FeeSetup, price: bigint): FeePreview {
  const platformFee = componentAmount(price, setup.platform, setup.rounding);
  const clientFee = componentAmount(price, setup.client, setup.rounding);
  const otherFee = componentAmount(price, setup.other, setup.rounding);
  return {
    price,
    platformFee,
    clientFee,
    otherFee,
    clientTotal: price + clientFee + otherFee,
    attorneyPayable: price - platformFee,
    rosunoFees: platformFee + clientFee,
  };
}

// A typed amount ("150", "92.50") in minor units for a currency with the
// given number of decimals, or null when it isn't a plain non-negative amount.
export function minorOfText(text: string, decimals: number): bigint | null {
  const match = /^(\d{1,9})(?:\.(\d+))?$/.exec(text.trim());
  if (match === null) {
    return null;
  }
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) {
    return null;
  }
  return BigInt(match[1] + fraction.padEnd(decimals, "0"));
}
