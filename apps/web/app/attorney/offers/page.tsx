// Attorney consultation offers (MVP-001 S6; PS-A3 section 4).
//
// Rendered on the server for every request and never indexed. The step-up
// gate comes first (MVP-001 S2); then the trusted session and the trusted
// attorney principal source decide access through the unchanged Security
// Shell, and the attorney's own offers and options are read from the
// database: the consultation types and lengths the platform permits now, the
// currencies available for the attorney's licensed jurisdictions, the current
// offers (an offer the platform no longer permits is marked so) and the
// withdrawn history. The page reads no route parameter, query, header, or
// cookie of its own. Nothing of a client, a request or an Intake is shown,
// and nothing suggests a price.
//
// DEV-001 release 4 (pass 14b; HOSTED-UX-AUDIT A3, UX plan 3.6; the owner's
// UI/UX design, Attorney.dc.html 592-607 Offerings & fees): the design's
// cards in one form: a card for each length the platform permits, with a
// switch and the fee field holding that length's current published fee (the
// attorney's own earlier entry, never a suggestion), a switch for each
// permitted consultation type, one fee per length applied to each type
// switched on, and one "Publish changes" (one plan of the existing set and
// withdraw writes). "What clients see" shows only what the public profile
// already shows (DEV-001 pass 11, A-PRICE-1: the public profile and offer
// reads, made as a visitor's page makes them, through the shared listing
// helper after the offers read; never a client fee or a total, A8). Earlier
// prices are collapsed, in local dates; a price the platform no longer
// permits (or in another currency) stays listed apart, still withdrawable.
// Wherever the platform has not set something up, the design's "Not
// available yet" says why.
//
// DEV-001 release 5 (the owner's directive of 2026-11-30): an applicant or
// an attorney under review may prepare fees here; the page says that
// clients see them only once the application is approved and the profile
// is listed (the public reads show offers only for a listed attorney).

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  isListed,
  resolveOwnListings,
  type OwnListingsView,
} from "../../../src/application/attorney-listing.ts";
import {
  resolveAttorneyOffers,
  type OfferView,
} from "../../../src/application/consultation-offers.ts";
import { DISCOVERY_SOURCES } from "../../../src/infrastructure/discovery/discovery-adapter.ts";
import { OFFER_SOURCES } from "../../../src/infrastructure/offers/consultation-offer-adapter.ts";
import { ATTORNEY_PROFESSIONAL_SOURCES } from "../../../src/infrastructure/professional/attorney-professional-adapter.ts";
import {
  AttorneyGate,
  AttorneyWorkspace,
  AVAILABILITY_PAGES,
  NotAvailableYet,
} from "../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  ButtonLink,
  Cluster,
  Text,
} from "../../../src/presentation/design-system.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";
import {
  feeInputOf,
  feeText,
  modalityText,
  NOT_OFFERED_NOW,
  TYPE_NOTES,
} from "../../../src/presentation/offer-labels.ts";
import { requireSteppedUp } from "../../account/gate.ts";
import { OfferingsForm, WithdrawOfferForm, type LengthCard } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Offerings & fees",
  robots: { index: false, follow: false },
};

function GateFrame({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <AttorneyGate titleId="attorney-offers-title" title={title}>
      {children}
    </AttorneyGate>
  );
}

const WORKSPACE = (
  <Cluster>
    <ButtonLink variant="tertiary" href="/attorney/dashboard">
      Back to Overview
    </ButtonLink>
  </Cluster>
);

// DEV-001 pass 11 (A-PRICE-1): the design's "What clients see": per
// jurisdiction where the public profile is listed, its listed prices and
// types as the public profile shows them; nothing else.
function WhatClientsSee({ listings }: { readonly listings: OwnListingsView }) {
  if (listings.status !== "ready") {
    return <Text tone="muted">This could not be checked right now.</Text>;
  }
  const shown = listings.listings.flatMap((listing) =>
    listing.profile !== null && listing.profile.status === "ready"
      ? [{ listing, offers: listing.profile.offers }]
      : [],
  );
  if (shown.length === 0) {
    return (
      <Text tone="muted">
        {listings.listings.some((listing) => isListed(listing))
          ? "Clients see no fees yet."
          : "Your public profile is not listed yet, so clients don’t see your fees."}
      </Text>
    );
  }
  return (
    <div className="stack">
      {shown.map(({ listing, offers }) => (
        <div key={listing.jurisdictionId}>
          <p className="sm b">
            {offers.length === 0
              ? "No lengths offered"
              : [
                  ...new Map(
                    offers.map((offer) => [
                      `${offer.durationMinutes}:${offer.listedPriceMinor}:${offer.currency}`,
                      `${offer.durationMinutes} min ${feeText(offer.listedPriceMinor, offer.currency)}`,
                    ]),
                  ).values(),
                ].join(" · ")}
          </p>
          <p className="xs muted">
            {[
              ...new Set(offers.map((offer) => modalityText(offer.modality))),
              listing.jurisdiction,
            ].join(" · ")}
          </p>
        </div>
      ))}
    </div>
  );
}

// What clients see for one length now: its fee (one per type when they
// differ).
function nowText(offers: readonly OfferView[]): string {
  const fees = [
    ...new Set(
      offers.map((offer) => feeText(offer.listedPriceMinor, offer.currency)),
    ),
  ];
  return fees.length <= 1
    ? (fees[0] ?? "Not offered")
    : offers
        .map(
          (offer) =>
            `${feeText(offer.listedPriceMinor, offer.currency)} ${modalityText(offer.modality).toLowerCase()}`,
        )
        .join(" · ");
}

export default async function AttorneyOffersPage() {
  // The offers belong to each request on the server; never prerender them.
  await connection();
  await requireSteppedUp("attorney", "/attorney/offers");
  const view = await resolveAttorneyOffers(OFFER_SOURCES);
  if (view.status === "sign-in-required") {
    return (
      <GateFrame title="Sign in to continue">
        <Text tone="muted">
          Offers are available only to a signed-in account with attorney access.
        </Text>
        <Cluster>
          <ButtonLink
            variant="primary"
            href="/sign-in?continuation=%2Fattorney%2Foffers"
          >
            Sign in
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <GateFrame title="Offers not available">
        <Alert tone="warning" title="No offers access" role="status">
          This account does not have access to attorney offers.
        </Alert>
        <Cluster>
          <ButtonLink variant="tertiary" href="/">
            Return to the home page
          </ButtonLink>
        </Cluster>
      </GateFrame>
    );
  }
  if (view.status !== "ready") {
    return (
      <GateFrame title="Offers unavailable">
        <Alert
          tone="error"
          title="Your offers could not be opened"
          role="alert"
        >
          Your offers could not be read right now. Please try again later.
        </Alert>
        {WORKSPACE}
      </GateFrame>
    );
  }
  const { options } = view;
  // DEV-001 pass 11 (A-PRICE-1): what the public profile shows, read after
  // the offers (each deciding access again).
  const listings = await resolveOwnListings(
    ATTORNEY_PROFESSIONAL_SOURCES,
    DISCOVERY_SOURCES,
  );
  const settable =
    options !== null && options.configured && options.currencies.length > 0
      ? options
      : null;
  // The currency the form publishes in: the one most current offers use,
  // else the first allowed one.
  const currency =
    settable === null
      ? null
      : (settable.currencies.find((code) =>
          view.current.some(
            (offer) => offer.permitted && offer.currency === code,
          ),
        ) ?? settable.currencies[0]);
  const inForm = (offer: OfferView) =>
    settable !== null &&
    offer.permitted &&
    offer.currency === currency &&
    settable.durations.includes(offer.durationMinutes) &&
    settable.modalities.includes(offer.modality);
  // Prices outside the form: a length or type the platform no longer
  // permits, or another currency.
  const others = view.current.filter((offer) => !inForm(offer));
  const lengths: readonly LengthCard[] =
    settable === null || currency === null
      ? []
      : settable.durations.map((minutes) => {
          const own = view.current.filter(
            (offer) => inForm(offer) && offer.durationMinutes === minutes,
          );
          return {
            minutes,
            on: own.length > 0,
            fee:
              own.length === 0
                ? ""
                : feeInputOf(own[0].listedPriceMinor, own[0].currency),
            now: nowText(own),
          };
        });
  const anyOffer = view.current.some(inForm);
  const types =
    settable === null
      ? []
      : settable.modalities.map((code) => ({
          code,
          label: modalityText(code),
          note: TYPE_NOTES[code] ?? null,
          // Without any offer yet, every permitted type starts switched on.
          on: anyOffer
            ? view.current.some(
                (offer) => inForm(offer) && offer.modality === code,
              )
            : true,
        }));
  const clientsSee = (
    <section
      className="w-box w-card2 w-ocard aw-clientsee"
      aria-labelledby="offer-public-title"
    >
      <div className="w-ch">
        <h2 className="w-h2" id="offer-public-title">
          What clients see
        </h2>
        <span className="tag">Published</span>
      </div>
      <WhatClientsSee listings={listings} />
    </section>
  );
  return (
    <AttorneyWorkspace
      section="availability"
      titleId="attorney-offers-title"
      title="Availability & pricing"
      description="When clients can request you, and what you charge"
      width="wide"
      pages={{
        label: "Availability sections",
        links: AVAILABILITY_PAGES,
        current: "/attorney/offers",
      }}
      // DEV-001 pass 16b: before approval, the applicant's own navigation
      // (fees are prepared from the applicant workspace's Overview).
      applicant={view.stage === "approved" ? null : "/attorney/application"}
    >
      {view.stage === "approved" ? null : (
        <div className="aw-offer-prep">
          <Alert tone="information" title="Prepare your fees now">
            Clients see your fees only once Rosuno approves your application and
            your profile is listed. Until then they&apos;re saved for you and
            shown to no one.
          </Alert>
        </div>
      )}
      {settable === null || currency === null ? (
        <div className="w-offer aw-offer2">
          <section
            className="w-box w-card2 aw-lengths"
            aria-labelledby="current-offers-title"
          >
            <div className="w-ch">
              <h2 className="w-h2" id="current-offers-title">
                Consultation lengths &amp; fees
              </h2>
            </div>
            <NotAvailableYet
              reason={
                options === null
                  ? "fees can't be set for this account right now."
                  : !options.configured
                    ? "Rosuno hasn’t set up consultation lengths and types yet, so fees can’t be set."
                    : "no currency is set up for your licensed jurisdictions yet, so fees can’t be set."
              }
            />
          </section>
          {clientsSee}
        </div>
      ) : (
        <OfferingsForm
          lengths={lengths}
          types={types}
          currencies={settable.currencies}
          currency={currency}
          clientsSee={clientsSee}
        />
      )}
      {others.length === 0 ? null : (
        <section
          className="w-box w-card2 aw-others"
          aria-labelledby="offer-others-title"
        >
          <div className="w-ch">
            <h2 className="w-h2" id="offer-others-title">
              {settable === null ? "Your current prices" : "Other prices"}
            </h2>
          </div>
          <div className="w-dl">
            {others.map((offer) => (
              <div className="w-dlr aw-dlr" key={offer.id}>
                <span className="sm b w-dld">
                  {`${offer.durationMinutes} min · ${modalityText(offer.modality)}`}
                </span>
                <span className="sm num">
                  {feeText(offer.listedPriceMinor, offer.currency)}
                </span>
                <span className="xs muted grow">
                  {offer.permitted
                    ? "In another currency · not changed by the form above"
                    : NOT_OFFERED_NOW}
                </span>
                <WithdrawOfferForm offerId={offer.id} />
              </div>
            ))}
          </div>
        </section>
      )}
      {view.history.length === 0 ? null : (
        <details className="w-box w-card2 aw-history">
          <summary className="aw-history-sum">
            <span className="w-h2">Earlier prices</span>
            <span className="xs muted">{`${view.history.length} earlier`}</span>
          </summary>
          <div className="w-dl">
            {view.history.map((offer) => (
              <div className="w-dlr aw-dlr" key={offer.id}>
                <span className="sm b w-dld">
                  {`${offer.durationMinutes} min · ${modalityText(offer.modality)}`}
                </span>
                <span className="sm num">
                  {feeText(offer.listedPriceMinor, offer.currency)}
                </span>
                <span className="xs muted grow">
                  <LocalTime at={offer.createdAt} style="date" />
                  {" – "}
                  <LocalTime
                    at={offer.withdrawnAt ?? offer.createdAt}
                    style="date"
                  />
                </span>
              </div>
            ))}
          </div>
        </details>
      )}
    </AttorneyWorkspace>
  );
}
