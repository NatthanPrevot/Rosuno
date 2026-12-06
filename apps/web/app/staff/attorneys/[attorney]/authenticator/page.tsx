// The staff-assisted lost-authenticator reset of one attorney (DEV-001
// release 6, pass 18c; owner decision #40, DEC-20261205-AUTHENTICATOR-RESET;
// pass 18d: owner decision #52, DEC-20261206-AUTHENTICATOR-RECOVERY-CHECKS).
//
// Rendered on the server for every request. The step-up gate comes first
// (aal2); access then needs the global reset_attorney_authenticator grant
// (the database decides again, and the read answers nothing for anyone
// else). The page shows whether the attorney has an authenticator, the two
// independently sourced identity checks (a call-back to the phone number in
// the official state bar record, and a confirmation through the email
// address officially listed there), each recorded with its evidence, the
// alternative path (unavailable until an approved alternative-recovery
// security policy exists), the previous resets, and the reset form, offered
// only once both checks succeeded: the two checks, the policy reference and
// the reason, with a confirmation.
// The reset removes the attorney's authenticators and sessions and records
// all of it; the account's enrolment marker is kept, so the attorney must
// set up a new authenticator before anything that needs two-step sign-in
// (never an MFA bypass). Staff cannot reset their own or another staff
// member's authenticator. The one route value read, attorney, only names
// the profile.

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  ALTERNATIVE_RECOVERY_UNAVAILABLE,
  CHECK_FRESHNESS_MS,
  resolveAttorneyAuthenticator,
  type RecoveryCheck,
  type ResetRecord,
} from "../../../../../src/application/staff-catalogs.ts";
import { STAFF_CATALOG_SOURCES } from "../../../../../src/infrastructure/staff/staff-catalogs-adapter.ts";
import {
  Alert,
  Button,
} from "../../../../../src/presentation/design-system.tsx";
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
import {
  RecordRecoveryCheckForm,
  ResetAuthenticatorForm,
} from "../../../catalog-forms.tsx";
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

const CHECK_NAMES = Object.freeze({
  bar_record_phone_callback: "Phone call-back to the bar record number",
  bar_record_email_confirmation: "Confirmation through the bar record email",
});

// A choice's text: the select cannot show the viewer's own time zone, so it
// names UTC.
function utcText(at: string): string {
  return `${new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(at))} UTC`;
}

// The checks a reset may still name: succeeded, unused, and recorded after
// the attorney's latest failed check; DEV-001 release 6 (pass 18e): and
// fresh (performed and recorded within the last 24 hours, and recorded after
// the attorney's latest reset). The database checks all of it again.
function usableChecks(
  checks: readonly RecoveryCheck[],
  kind: RecoveryCheck["kind"],
  resets: readonly ResetRecord[],
  now: number,
): readonly { readonly id: string; readonly label: string }[] {
  const lastFailure = checks
    .filter((check) => check.outcome === "failed")
    .reduce(
      (latest, check) => Math.max(latest, Date.parse(check.recordedAt)),
      0,
    );
  const lastReset = resets.reduce(
    (latest, reset) => Math.max(latest, Date.parse(reset.at)),
    0,
  );
  const fresh = now - CHECK_FRESHNESS_MS;
  return checks
    .filter(
      (check) =>
        check.kind === kind &&
        check.outcome === "succeeded" &&
        !check.used &&
        Date.parse(check.recordedAt) > lastFailure &&
        Date.parse(check.recordedAt) > lastReset &&
        Date.parse(check.recordedAt) >= fresh &&
        Date.parse(check.performedAt) >= fresh,
    )
    .map((check) => ({
      id: check.id,
      label: `${check.contact} · ${utcText(check.performedAt)}${check.byYou ? " · by you" : ""}`,
    }));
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
  // Read once per request (the page is rendered for every request).
  const now = Date.now();
  const phoneChecks = usableChecks(
    facts.checks,
    "bar_record_phone_callback",
    facts.resets,
    now,
  );
  const emailChecks = usableChecks(
    facts.checks,
    "bar_record_email_confirmation",
    facts.resets,
    now,
  );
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
          app. A reset needs two independent identity checks that both
          succeeded: call the attorney back on the phone number listed in their
          official state bar record, and get their confirmation through the
          email address officially listed there. Record each check below. The
          reset signs the attorney out everywhere and removes their
          authenticators; they keep their account and must set up a new
          authenticator before they can use anything that needs two-step
          sign-in. It never turns two-step sign-in off.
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
      {blocked !== null ? (
        <Block title="Reset">
          <Alert tone="information" title="No reset is offered" role="status">
            {blocked}
          </Alert>
        </Block>
      ) : (
        <>
          <Block title="Check 1 · Phone call-back">
            <Note>
              Find the phone number in the attorney&apos;s official state bar
              record (not a number they gave you), call them, and confirm the
              request with them.
            </Note>
            {phoneChecks.length > 0 ? (
              <Alert tone="success" title="Call-back recorded" role="status">
                A succeeded call-back is ready for the reset. Record another
                only if you performed one again.
              </Alert>
            ) : null}
            <RecordRecoveryCheckForm
              attorney={facts.attorneyId}
              kind="bar_record_phone_callback"
            />
          </Block>
          <Block title="Check 2 · Email confirmation">
            <Note>
              Write to the email address listed in the official state bar record
              (not an address they gave you) and record the attorney&apos;s
              confirmation from it.
            </Note>
            {emailChecks.length > 0 ? (
              <Alert tone="success" title="Confirmation recorded" role="status">
                A succeeded confirmation is ready for the reset. Record another
                only if you performed one again.
              </Alert>
            ) : null}
            <RecordRecoveryCheckForm
              attorney={facts.attorneyId}
              kind="bar_record_email_confirmation"
            />
          </Block>
          <Block title="Alternative verification">
            <Note>
              When official contact information is unavailable, an alternative
              identity verification may only follow an approved security policy.
            </Note>
            <Button
              variant="secondary"
              disabled
              aria-describedby="alternative-recovery-reason"
            >
              Use an alternative verification
            </Button>
            <p className="st-emd" id="alternative-recovery-reason">
              {ALTERNATIVE_RECOVERY_UNAVAILABLE}.
            </p>
          </Block>
          <Block title="Reset">
            {phoneChecks.length === 0 || emailChecks.length === 0 ? (
              <>
                <Button
                  variant="primary"
                  disabled
                  aria-describedby="reset-disabled-reason"
                >
                  Reset the authenticator
                </Button>
                <p className="st-emd" id="reset-disabled-reason">
                  {phoneChecks.length === 0 && emailChecks.length === 0
                    ? "Record a succeeded phone call-back and a succeeded email confirmation first."
                    : phoneChecks.length === 0
                      ? "Record a succeeded phone call-back first."
                      : "Record a succeeded email confirmation first."}
                </p>
              </>
            ) : (
              <ResetAuthenticatorForm
                attorney={facts.attorneyId}
                phoneChecks={phoneChecks}
                emailChecks={emailChecks}
              />
            )}
          </Block>
        </>
      )}
      <Block title="Identity checks recorded">
        {facts.checks.length === 0 ? (
          <p className="st-emd">
            No identity check is recorded for this attorney.
          </p>
        ) : (
          <ItemList label="Identity checks recorded">
            {facts.checks.map((check) => (
              <ItemRow
                key={check.id}
                title={CHECK_NAMES[check.kind]}
                status={
                  check.outcome === "succeeded"
                    ? { tone: "success", label: "Succeeded" }
                    : { tone: "error", label: "Failed" }
                }
                detail={
                  <>
                    <LocalTime at={check.performedAt} /> · {check.contact} ·{" "}
                    {check.source}
                    {check.used ? " · used for a reset" : ""}
                    {check.byYou ? " · by you" : ""}
                  </>
                }
              />
            ))}
          </ItemList>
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
                detail={`Identity verification: ${reset.method} · ${reset.factorsRemoved} ${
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
            ...facts.checks.map(
              (check) => [`Check ${check.recordedAt}`, check.id] as const,
            ),
          ]}
        />
      </Block>
    </RecordPanel>
  );
}
