"use client";

// Attorney consultation offer forms (MVP-001 S6; PS-A3 section 4).
//
// Each form posts to its server action and shows only the fixed message for
// the state that action returns. The server decides afresh on every
// submission. The choices offered are exactly the platform's permitted types
// and lengths and the attorney's allowed currencies, as the database reported
// them; the price is the attorney's own entry. A hidden field only names
// which of the attorney's own offers a withdrawal concerns; the server checks
// that ownership itself. Plain entries are kept when React resets a form
// after a refused submission (MVP-001 D-2).
//
// DEV-001 release 4 (pass 14b; HOSTED-UX-AUDIT A3, UX plan 3.6;
// Attorney.dc.html 592-607): the design's one form in place of a form per
// length: a card for each permitted length with a switch and the fee field
// (holding the length's current published fee, the attorney's own earlier
// entry), a switch for each permitted consultation type, and one "Publish
// changes". One fee per length applies to each type switched on; the server
// plans and makes the existing writes. A typed fee switches its length on.

import { useActionState, useState, type ReactNode } from "react";

import {
  INITIAL_OFFER_STATE,
  type OfferActionState,
} from "../../../src/application/consultation-offers.ts";
import { Alert } from "../../../src/presentation/design-system.tsx";
import { keepEntries } from "../../../src/presentation/form-entries.ts";
import {
  currencySymbolOf,
  offerMessage,
} from "../../../src/presentation/offer-labels.ts";
import { publishOfferings, withdrawOfferAction } from "./actions.ts";

function errorsOf(state: OfferActionState, field: string) {
  return state.status === "invalid" ? state.fieldErrors[field] : undefined;
}

function Outcome({ state }: { readonly state: OfferActionState }) {
  const message = offerMessage(state);
  if (message === null) {
    return null;
  }
  return (
    <Alert
      tone={message.tone}
      title={message.title}
      role={message.tone === "error" ? "alert" : "status"}
    >
      {message.body}
    </Alert>
  );
}

export type LengthCard = {
  readonly minutes: number;
  // Offered now (in the publish currency, in some permitted type).
  readonly on: boolean;
  // The current published fee in the field's own form ("90"), or "".
  readonly fee: string;
  // What clients see for this length now ("$90", "$90 video · $80 audio",
  // "Not offered").
  readonly now: string;
};

export type TypeSwitch = {
  readonly code: string;
  readonly label: string;
  readonly note: string | null;
  readonly on: boolean;
};

// The design's switch over a real checkbox, so the form posts it without
// script (the checkbox is the control; the switch is its picture).
function Switch({
  name,
  value,
  label,
  checked,
  onChange,
}: {
  readonly name: string;
  readonly value: string;
  readonly label: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <label className="aw-sw">
      <input
        className="aw-swi"
        type="checkbox"
        role="switch"
        name={name}
        value={value}
        checked={checked}
        aria-label={label}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className={checked ? "switch on" : "switch"} aria-hidden="true" />
    </label>
  );
}

export function OfferingsForm({
  lengths,
  types,
  currencies,
  currency: initialCurrency,
  clientsSee,
}: {
  readonly lengths: readonly LengthCard[];
  readonly types: readonly TypeSwitch[];
  readonly currencies: readonly string[];
  readonly currency: string;
  // "What clients see": the public profile's own read, from the server.
  readonly clientsSee: ReactNode;
}) {
  const [state, formAction, pending] = useActionState(
    publishOfferings,
    INITIAL_OFFER_STATE,
  );
  const [currency, setCurrency] = useState(initialCurrency);
  const [on, setOn] = useState<Readonly<Record<number, boolean>>>(() =>
    Object.fromEntries(lengths.map((length) => [length.minutes, length.on])),
  );
  const [fees, setFees] = useState<Readonly<Record<number, string>>>(() =>
    Object.fromEntries(lengths.map((length) => [length.minutes, length.fee])),
  );
  const [typesOn, setTypesOn] = useState<Readonly<Record<string, boolean>>>(
    () => Object.fromEntries(types.map((type) => [type.code, type.on])),
  );
  const symbol = currencySymbolOf(currency);
  const changed =
    currency !== initialCurrency ||
    lengths.some(
      (length) =>
        on[length.minutes] !== length.on ||
        (on[length.minutes] && fees[length.minutes] !== length.fee),
    ) ||
    types.some((type) => typesOn[type.code] !== type.on);
  const noLength = !lengths.some((length) => on[length.minutes]);
  const noType = !types.some((type) => typesOn[type.code]);
  return (
    <form
      className="w-offer aw-offer2"
      action={formAction}
      onReset={keepEntries([
        "currency",
        "length",
        "type",
        ...lengths.map((length) => `price_${length.minutes}`),
      ])}
    >
      <section
        className="w-box w-card2 aw-lengths"
        aria-labelledby="current-offers-title"
      >
        <div className="w-ch">
          <h2 className="w-h2" id="current-offers-title">
            Consultation lengths &amp; fees
          </h2>
          <span className="grow"></span>
          {currencies.length > 1 ? (
            <select
              className="selx aw-cur"
              name="currency"
              aria-label="Currency"
              value={currency}
              onChange={(event) => setCurrency(event.target.value)}
            >
              {currencies.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          ) : (
            <input type="hidden" name="currency" value={currency} />
          )}
        </div>
        <div className="w-durs aw-durs3">
          {lengths.map((length) => {
            const active = on[length.minutes] === true;
            const errors = errorsOf(state, `price_${length.minutes}`);
            return (
              <div
                className={active ? "w-dur on" : "w-dur"}
                key={length.minutes}
              >
                <div className="row between">
                  <span className="b">{`${length.minutes} min`}</span>
                  <Switch
                    name="length"
                    value={String(length.minutes)}
                    label={`Offer ${length.minutes} min consultations`}
                    checked={active}
                    onChange={(checked) =>
                      setOn((value) => ({
                        ...value,
                        [length.minutes]: checked,
                      }))
                    }
                  />
                </div>
                <label className={errors === undefined ? "w-fee" : "w-fee bad"}>
                  <span aria-hidden="true">{symbol}</span>
                  <input
                    name={`price_${length.minutes}`}
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="Your fee"
                    aria-label={`Fee for ${length.minutes} min`}
                    aria-invalid={errors === undefined ? undefined : true}
                    value={fees[length.minutes] ?? ""}
                    onChange={(event) => {
                      const typed = event.target.value;
                      setFees((value) => ({
                        ...value,
                        [length.minutes]: typed,
                      }));
                      if (typed.trim() !== "" && !active) {
                        setOn((value) => ({
                          ...value,
                          [length.minutes]: true,
                        }));
                      }
                    }}
                  />
                </label>
                <span className="xs muted">
                  {active ? `Now: ${length.now}` : "Not offered"}
                </span>
                {errors === undefined ? null : (
                  <span className="err xs" role="alert">
                    {errors[0]}
                  </span>
                )}
              </div>
            );
          })}
        </div>
        <p className="xs subtle aw-offer-note">
          You set every fee. A new fee applies to new requests; requests already
          made keep the fee they were made at.
        </p>
      </section>
      <section
        className="w-box w-card2 aw-types"
        aria-labelledby="offer-types-title"
      >
        <div className="w-ch">
          <h2 className="w-h2" id="offer-types-title">
            Consultation types
          </h2>
        </div>
        {types.map((type) => (
          <div className="set-row" key={type.code}>
            <div>
              <p className="sm b">{type.label}</p>
              {type.note === null ? null : (
                <p className="xs muted">{type.note}</p>
              )}
            </div>
            <Switch
              name="type"
              value={type.code}
              label={`Offer ${type.label}`}
              checked={typesOn[type.code] === true}
              onChange={(checked) =>
                setTypesOn((value) => ({ ...value, [type.code]: checked }))
              }
            />
          </div>
        ))}
        <p className="xs subtle aw-offer-note">
          Each length you offer is offered in every type switched on, at the
          same fee.
        </p>
      </section>
      {clientsSee}
      <div className="aw-publish">
        <Outcome state={state} />
        {changed && (noLength || noType) ? (
          <p className="xs muted" role="status">
            {noLength
              ? "With no length switched on, clients can’t book you."
              : "With no type switched on, clients can’t book you."}
          </p>
        ) : null}
        <div className="row aw-publish-row">
          <span className="xs muted">
            {changed ? "You have unpublished changes" : "All changes published"}
          </span>
          <span className="grow"></span>
          <button
            type="submit"
            className="btn btn-ink btn-sm"
            disabled={pending || !changed}
          >
            {pending ? "Publishing…" : "Publish changes"}
          </button>
        </div>
      </div>
    </form>
  );
}

export function WithdrawOfferForm({ offerId }: { readonly offerId: string }) {
  const [state, formAction, pending] = useActionState(
    withdrawOfferAction,
    INITIAL_OFFER_STATE,
  );
  return (
    <form action={formAction} className="aw-rmform">
      <input type="hidden" name="offer" value={offerId} />
      <button type="submit" className="link xs w-danger" disabled={pending}>
        {pending ? "Withdrawing…" : "Withdraw"}
      </button>
      <Outcome state={state} />
    </form>
  );
}
