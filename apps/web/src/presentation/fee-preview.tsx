"use client";

// The fee calculation preview (DEV-001): type a listed price and see, at once,
// what the client pays, what the attorney receives and what the fee version
// comes to for Rosuno. Display only; the database computes the real amounts
// when a consultation is booked.

import { useId, useState } from "react";

import {
  minorOfText,
  previewFees,
  type FeeSetup,
} from "../application/fee-preview.ts";
import { moneyText } from "./request-labels.ts";

function decimalsOf(currency: string): number {
  return (
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2
  );
}

export function FeePreview({
  setup,
  start,
}: {
  readonly setup: FeeSetup;
  // A starting price in whole currency units.
  readonly start: string;
}) {
  const id = useId();
  const [text, setText] = useState(start);
  const decimals = decimalsOf(setup.currency);
  const price = minorOfText(text, decimals);
  const shown = price === null ? null : previewFees(setup, price);
  const money = (minor: bigint) => moneyText(Number(minor), setup.currency);
  return (
    <div className="st-fee-preview">
      <div className="fld">
        <label htmlFor={`${id}-price`}>Listed price ({setup.currency})</label>
        <input
          id={`${id}-price`}
          className={price === null ? "inp bad" : "inp"}
          inputMode="decimal"
          autoComplete="off"
          value={text}
          onChange={(event) => setText(event.target.value)}
          aria-invalid={price === null ? true : undefined}
          aria-describedby={`${id}-note`}
        />
        <p id={`${id}-note`} className="st-emd">
          {price === null
            ? `Enter an amount with at most ${decimals} decimal places.`
            : "Try any price an attorney might list. Nothing is saved."}
        </p>
      </div>
      {shown === null ? null : (
        <dl className="st-kv st-fee-lines" aria-live="polite">
          <div>
            <dt>Listed price</dt>
            <dd>{money(shown.price)}</dd>
          </div>
          <div>
            <dt>Client fee</dt>
            <dd>{money(shown.clientFee)}</dd>
          </div>
          <div>
            <dt>Other required fee</dt>
            <dd>{money(shown.otherFee)}</dd>
          </div>
          <div className="st-fee-total">
            <dt>Client pays</dt>
            <dd>{money(shown.clientTotal)}</dd>
          </div>
          <div>
            <dt>Platform fee (from the attorney)</dt>
            <dd>{money(shown.platformFee)}</dd>
          </div>
          <div className="st-fee-total">
            <dt>Attorney receives</dt>
            <dd>{money(shown.attorneyPayable)}</dd>
          </div>
          <div>
            <dt>Rosuno fees (platform + client)</dt>
            <dd>{money(shown.rosunoFees)}</dd>
          </div>
        </dl>
      )}
    </div>
  );
}
