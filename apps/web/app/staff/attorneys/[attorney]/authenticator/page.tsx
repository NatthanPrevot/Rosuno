// The staff-assisted lost-authenticator reset of one attorney (DEV-001
// release 6, pass 18c; owner decision #40, DEC-20261205-AUTHENTICATOR-RESET).
//
// Rendered on the server for every request. The step-up gate comes first
// (aal2); access then needs the global reset_attorney_authenticator grant
// (the database decides again, and the read answers nothing for anyone
// else). The page shows whether the attorney has an authenticator, the
// previous resets, and the form: the approved identity check staff used
// (only the checks staff configured under Jurisdictions are offered), what
// they checked, the policy reference and the reason, with a confirmation.
// The reset removes the attorney's authenticators and sessions and records
// all of it; the account's enrolment marker is kept, so the attorney must
// set up a new authenticator before anything that needs two-step sign-in
// (never an MFA bypass). Staff cannot reset their own or another staff
// member's authenticator. The one route value read, attorney, only names
// the profile.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolveAttorneyAuthenticator } from "../../../../../src/application/staff-catalogs.ts";
import { STAFF_CATALOG_SOURCES } from "../../../../../src/infrastructure/staff/staff-catalogs-adapter.ts";
import { RESET_METHOD_NONE } from "../../../../../src/presentation/catalog-labels.ts";
import { Alert } from "../../../../../src/presentation/design-system.tsx";
import {
  LocalTime,
  LocalZoneLabel,
} from "../../../../../src/presentation/local-time.tsx";
import { RecordReference } from "../../../../../src/presentation/record-reference.tsx";
import {
  ItemList,
  ItemRow,
  TechnicalDetails,
} from "../../../../../src/presentation/staff-record.tsx";
import {
  Block,
  KeyValues,
  Note,
  RecordPanel,
} from "../../../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../../../account/gate.ts";
import { ResetAuthenticatorForm } from "../../../catalog-forms.tsx";
import { refusalPage } from "../../../frame.tsx";

export const metadata: Metadata = {
  title: "Reset an authenticator",
  robots: { index: false, follow: false },
};

function authenticatorText(
  hasVerifiedFactor: boolean | null,
  factorCount: number | null,
): string {
  if (hasVerifiedFactor === null || factorCount === null) {
    return "Could not be read from the sign-in service right now";
  }
  if (factorCount === 0) {
    return "None set up";
  }
  return hasVerifiedFactor
    ? `Set up (${factorCount} ${factorCount === 1 ? "authenticator" : "authenticators"})`
    : "Set-up started but not finished";
}

export default async function AuthenticatorResetPage({
  params,
}: {
  readonly params: Promise<{ readonly attorney: string }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp(
    "staff",
    "/staff/attorneys/[attorney]/authenticator",
    params,
  );
  const { attorney } = await params;
  const view = await resolveAttorneyAuthenticator(
    STAFF_CATALOG_SOURCES,
    attorney,
  );
  if (view.status !== "ready") {
    return refusalPage(
      view,
      "/staff/attorneys/[attorney]/authenticator",
      "Authenticator reset",
      params,
    );
  }
  const facts = view.facts;
  const blocked = facts.isSelf
    ? "You cannot reset your own authenticator. Another staff member with this permission must do it."
    : facts.isStaff
      ? "This account belongs to a staff member. Staff authenticators are not reset here."
      : facts.accountState !== "active"
        ? "The account is not active, so its authenticator is not reset."
        : facts.factorCount === 0
          ? "The attorney has no authenticator to remove. At their next sign-in they are asked to set one up."
          : null;
  return (
    <RecordPanel
      titleId="staff-configuration-title"
      title={`Reset the authenticator of ${facts.displayName ?? "this attorney"}`}
      sub={
        <>
          Lost-authenticator recovery · <LocalZoneLabel prefix="times in" />
        </>
      }
      reference={<RecordReference id={facts.attorneyId} />}
      back={{
        href: `/staff/attorneys/${facts.attorneyId}`,
        label: "Attorney operations",
      }}
    >
      <Block title="Before you start">
        <Note>
          Use this only when the attorney has lost access to their authenticator
          app. Verify their identity first, using one of the approved identity
          checks, outside the platform. The reset signs the attorney out
          everywhere and removes their authenticators; they keep their account
          and must set up a new authenticator before they can use anything that
          needs two-step sign-in. It never turns two-step sign-in off.
        </Note>
      </Block>
      <Block title="Sign-in security">
        <KeyValues
          items={[
            ["Attorney", facts.displayName ?? "No name recorded"],
            [
              "Account",
              facts.accountState === "active" ? "Active" : "Not active",
            ],
            [
              "Authenticator",
              authenticatorText(facts.hasVerifiedFactor, facts.factorCount),
            ],
            [
              "Two-step sign-in",
              facts.enrolmentRecorded
                ? "Required (set up before; stays required after a reset)"
                : "Not set up yet",
            ],
          ]}
        />
      </Block>
      <Block title="Reset">
        {blocked !== null ? (
          <Alert tone="information" title="No reset is offered" role="status">
            {blocked}
          </Alert>
        ) : facts.methods.length === 0 ? (
          <Alert
            tone="warning"
            title="No approved identity check"
            role="status"
          >
            {RESET_METHOD_NONE}
          </Alert>
        ) : (
          <ResetAuthenticatorForm
            attorney={facts.attorneyId}
            methods={facts.methods}
          />
        )}
      </Block>
      <Block title="Previous resets">
        {facts.resets.length === 0 ? (
          <p className="st-emd">No reset is recorded for this attorney.</p>
        ) : (
          <ItemList label="Previous resets">
            {facts.resets.map((reset) => (
              <ItemRow
                key={reset.id}
                title={<LocalTime at={reset.at} />}
                detail={`Identity check: ${reset.method} · ${reset.factorsRemoved} ${
                  reset.factorsRemoved === 1
                    ? "authenticator removed"
                    : "authenticators removed"
                }${reset.byYou ? " · by you" : ""}`}
              />
            ))}
          </ItemList>
        )}
      </Block>
      <Block>
        <TechnicalDetails
          items={[
            ["Attorney profile", facts.attorneyId],
            ["Profile state", facts.profileState],
            ["Account state", facts.accountState],
            ...facts.resets.map(
              (reset) => [`Reset ${reset.at}`, reset.id] as const,
            ),
          ]}
        />
      </Block>
    </RecordPanel>
  );
}
