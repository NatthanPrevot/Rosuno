// Attorney consultation offers (MVP-001 S6; PS-A3 section 4).
//
// Rendered on the server for every request and never indexed. The step-up
// gate comes first (MVP-001 S2); then the trusted session and the trusted
// attorney principal source decide access through the unchanged Security
// Shell, and the attorney's own offers and options are read from the
// database: the consultation types and lengths the platform permits now, the
// currencies available for the attorney's licensed jurisdictions, the current
// offers (an offer the platform no longer permits is marked so) and the
// withdrawn history, with every instant in UTC. The page reads no route
// parameter, query, header, or cookie of its own. Nothing of a client, a
// request or an Intake is shown, and nothing suggests a price.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, the attorney
// workspace Availability & pricing, Offerings & fees): the workspace frame
// around the design's consultation lengths and fees (one card per current
// offer, with the existing withdrawal form), the existing price form and
// the earlier prices. A visitor the page does not admit sees the design's
// signed-out panel.
//
// DEV-001 pass 11 (PASS3 A-PRICE-1/2; Attorney.dc.html 596-606):
// - one row per length the platform permits now, each with its current
//   prices (and their withdrawal) and its own price form; prices for a
//   length or type no longer permitted are listed apart, still withdrawable;
// - "What clients see": per licensed jurisdiction where the profile is
//   listed, the listed prices exactly as the public profile shows them (the
//   public profile and offer reads, made as a visitor's page makes them,
//   through the shared listing helper after the offers read). Never a client
//   fee or a total (A8): only what the public profile already shows.

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import {
  isListed,
  resolveOwnListings,
  type OwnListingsView,
} from "../../../src/application/attorney-listing.ts";
import { resolveAttorneyOffers } from "../../../src/application/consultation-offers.ts";
import { DISCOVERY_SOURCES } from "../../../src/infrastructure/discovery/discovery-adapter.ts";
import { OFFER_SOURCES } from "../../../src/infrastructure/offers/consultation-offer-adapter.ts";
import { ATTORNEY_PROFESSIONAL_SOURCES } from "../../../src/infrastructure/professional/attorney-professional-adapter.ts";
import {
  AttorneyGate,
  AttorneyWorkspace,
  AVAILABILITY_PAGES,
  Card,
  Pill,
} from "../../../src/presentation/attorney-workspace.tsx";
import {
  Alert,
  ButtonLink,
  Cluster,
  Table,
  Text,
} from "../../../src/presentation/design-system.tsx";
import {
  durationText,
  modalityText,
  moneyText,
  NO_CURRENCY,
  NOT_OFFERED_NOW,
  OFFERS_INTRO,
  OFFERS_NOT_APPROVED,
  OFFERS_NOT_CONFIGURED,
  utcText,
} from "../../../src/presentation/offer-labels.ts";
import { requireSteppedUp } from "../../account/gate.ts";
import { SetOfferForm, WithdrawOfferForm } from "./forms.tsx";

export const metadata: Metadata = {
  title: "Offers",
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
              : offers
                  .map(
                    (offer) =>
                      `${durationText(offer.durationMinutes)} ${moneyText(offer.listedPriceMinor, offer.currency)}`,
                  )
                  .join(" · ")}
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
  // Prices for a length or type the platform no longer permits.
  const others = view.current.filter(
    (offer) =>
      !offer.permitted ||
      settable === null ||
      !settable.durations.includes(offer.durationMinutes),
  );
  return (
    <AttorneyWorkspace
      section="availability"
      titleId="attorney-offers-title"
      title="Availability & pricing"
      description="When clients can request you, and what you charge"
      width="medium"
      pages={{
        label: "Availability sections",
        links: AVAILABILITY_PAGES,
        current: "/attorney/offers",
      }}
    >
      <p className="xs subtle aw-lead">{OFFERS_INTRO}</p>
      <div className="w-offer aw-offer">
        <Card id="current-offers-title" title="Consultation lengths & fees">
          {options === null ? (
            <Text tone="muted">{OFFERS_NOT_APPROVED}</Text>
          ) : !options.configured ? (
            <Alert tone="information" title="Not configured yet" role="status">
              {OFFERS_NOT_CONFIGURED}
            </Alert>
          ) : options.currencies.length === 0 ? (
            <Alert tone="information" title="No currency yet" role="status">
              {NO_CURRENCY}
            </Alert>
          ) : null}
          {settable === null ? null : (
            <>
              <Text tone="muted">
                Setting a price for a consultation you already offer in the same
                currency replaces its price for new requests.
              </Text>
              <div className="w-durs aw-durs aw-lenfees">
                {settable.durations.map((minutes) => {
                  const own = view.current.filter(
                    (offer) =>
                      offer.permitted && offer.durationMinutes === minutes,
                  );
                  return (
                    <div
                      className={own.length === 0 ? "w-dur" : "w-dur on"}
                      key={minutes}
                    >
                      <span className="b">{durationText(minutes)}</span>
                      {own.length === 0 ? (
                        <span className="xs muted">
                          No fee set · clients can’t request this length yet
                        </span>
                      ) : (
                        own.map((offer) => (
                          <div className="stack" key={offer.id}>
                            <span className="xs muted">
                              {modalityText(offer.modality)}
                            </span>
                            <span className="w-big num">
                              {moneyText(
                                offer.listedPriceMinor,
                                offer.currency,
                              )}
                            </span>
                            <Pill tone="success">Offered</Pill>
                            <WithdrawOfferForm offerId={offer.id} />
                          </div>
                        ))
                      )}
                      <SetOfferForm
                        duration={minutes}
                        modalities={settable.modalities}
                        currencies={settable.currencies}
                      />
                    </div>
                  );
                })}
              </div>
            </>
          )}
          {others.length === 0 ? null : (
            <>
              <p className="lbl aw-perf-ledger">
                {settable === null ? "Your current prices" : "Not offered now"}
              </p>
              <div className="w-durs aw-durs">
                {others.map((offer) => (
                  <div
                    className={offer.permitted ? "w-dur on" : "w-dur"}
                    key={offer.id}
                  >
                    <span className="b">
                      {`${modalityText(offer.modality)}, ${durationText(offer.durationMinutes)}`}
                    </span>
                    <span className="w-big num">
                      {moneyText(offer.listedPriceMinor, offer.currency)}
                    </span>
                    {offer.permitted ? (
                      <Pill tone="success">Offered</Pill>
                    ) : (
                      <Pill tone="neutral">{NOT_OFFERED_NOW}</Pill>
                    )}
                    <WithdrawOfferForm offerId={offer.id} />
                  </div>
                ))}
              </div>
            </>
          )}
          {settable === null && view.current.length === 0 ? (
            <Text tone="muted">You do not offer any consultation yet.</Text>
          ) : null}
        </Card>
        <Card id="offer-public-title" title="What clients see">
          <p className="xs subtle">As shown on your public profile</p>
          <WhatClientsSee listings={listings} />
        </Card>
        <Card id="offer-history-title" title="Earlier prices">
          {view.history.length === 0 ? (
            <Text tone="muted">No earlier prices.</Text>
          ) : (
            <Table id="attorney-offer-history" caption="Your earlier prices">
              <thead>
                <tr>
                  <th scope="col">Consultation</th>
                  <th scope="col">Price</th>
                  <th scope="col">From</th>
                  <th scope="col">Until</th>
                </tr>
              </thead>
              <tbody>
                {view.history.map((offer) => (
                  <tr key={offer.id}>
                    <th scope="row">
                      {`${modalityText(offer.modality)}, ${durationText(offer.durationMinutes)}`}
                    </th>
                    <td>{moneyText(offer.listedPriceMinor, offer.currency)}</td>
                    <td>{utcText(offer.createdAt)}</td>
                    <td>{utcText(offer.withdrawnAt ?? offer.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      </div>
      {WORKSPACE}
    </AttorneyWorkspace>
  );
}
