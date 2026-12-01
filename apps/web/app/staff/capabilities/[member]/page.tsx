// One staff member's capabilities (MVP-001 S1).
//
// Rendered on the server for every request. The route segment only names
// which staff member to look at: a fresh staff identity and the database's
// own capability predicate decide access, and a member the caller's session
// cannot read looks exactly like one that does not exist. A grant is offered
// only to an active staff member other than the caller; the database refuses
// a self-grant and an inactive target again.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, the staff member record):
// the design's record panel with the staff profile pill, the member, the
// grants (each with its revoke form while it stands) and the unchanged grant
// form or the fixed reason none is offered. The member's sessions wait for a
// decision (A42) and are shown as not available yet.
//
// DEV-001 (owner-reported defect): the member is identified by the display
// name when one is recorded, otherwise by the email address, with the email
// address shown (staff_member_identities, the same capability administration
// authorization). Every grant shows its capability in plain words beside its
// code, its scope, who granted it (a staff member's name and email address),
// when, its expiry and its state; standing grants first, ended ones after.
// The grant form is shown directly, its capability picker in plain words;
// revoking still goes through the existing audited revoke function.
//
// DEV-001 release 4 (pass 15b; HOSTED-UX-AUDIT S9; UX plan package 6): the
// grants as a compact list (the permission's plain name, its state, and a
// sub-row with the scope, who granted it, when and the expiry, in the
// viewer's own time), "permission" in the words, revoke behind a
// confirmation, and the codes and ids under Technical details.

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  resolveMemberCapabilities,
  type GrantRow,
} from "../../../../src/application/staff-configuration.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import {
  Alert,
  Disclosure,
} from "../../../../src/presentation/design-system.tsx";
import { humanizeCode } from "../../../../src/presentation/code-labels.ts";
import { LocalTime } from "../../../../src/presentation/local-time.tsx";
import {
  capabilityLabel,
  GRANT_STATE_LABELS,
} from "../../../../src/presentation/staff-configuration-labels.ts";
import {
  ItemList,
  ItemRow,
  TechnicalDetails,
} from "../../../../src/presentation/staff-record.tsx";
import {
  Block,
  KeyValues,
  NotAvailableYet,
  RecordPanel,
} from "../../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import { BoundNotice, refusalPage } from "../../frame.tsx";
import { GrantCapabilityForm, RevokeCapabilityForm } from "../forms.tsx";

export const metadata: Metadata = {
  title: "Staff member capabilities",
  robots: { index: false, follow: false },
};

// One grant: its permission in plain words, its state, a sub-row with its
// scope, grantor, times and expiry, and, while it stands, its revoke form.
function GrantItem({
  grant,
  member,
}: {
  readonly grant: GrantRow;
  readonly member: string;
}) {
  const state = GRANT_STATE_LABELS[grant.state];
  const by =
    grant.grantedBy === null
      ? "someone who is not a staff member"
      : grant.grantedBy.name === grant.grantedBy.email
        ? grant.grantedBy.email
        : `${grant.grantedBy.name} (${grant.grantedBy.email})`;
  return (
    <ItemRow
      title={capabilityLabel(grant.capability)}
      status={{ tone: state.tone, label: state.label }}
      detail={
        <>
          {`${grant.jurisdiction} · granted `}
          <LocalTime at={grant.grantedAt} />
          {` by ${by} · `}
          {grant.expiresAt === null ? (
            "does not expire"
          ) : (
            <>
              {"expires "}
              <LocalTime at={grant.expiresAt} />
            </>
          )}
          {grant.revokedAt === null ? null : (
            <>
              {" · revoked "}
              <LocalTime at={grant.revokedAt} />
            </>
          )}
        </>
      }
    >
      {grant.revokedAt === null ? (
        <RevokeCapabilityForm
          grant={grant.id}
          permission={capabilityLabel(grant.capability)}
          member={member}
        />
      ) : null}
    </ItemRow>
  );
}

export default async function MemberCapabilitiesPage({
  params,
}: {
  readonly params: Promise<{ readonly member: string }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/capabilities/[member]", params);
  const { member } = await params;
  const view = await resolveMemberCapabilities(
    STAFF_CONFIGURATION_SOURCES,
    member,
  );
  if (view.status !== "ready") {
    return refusalPage(
      view,
      "/staff/capabilities/[member]",
      "Staff member capabilities",
      params,
    );
  }
  const m = view.member;
  // Standing grants (current or not yet in effect) first; ended ones after.
  const standing = view.grants.filter(
    (g) => g.state === "current" || g.state === "scheduled",
  );
  const ended = view.grants.filter(
    (g) => g.state !== "current" && g.state !== "scheduled",
  );
  const choices = view.capabilities.map((c) => ({
    value: c.value,
    label: capabilityLabel(c.value),
  }));
  return (
    <RecordPanel
      titleId="staff-configuration-title"
      title={m.isYou ? `${m.name} (you)` : m.name}
      sub={`${m.email ?? "Email not available"} · Staff member`}
      pill={{
        tone: m.staffState === "active" ? "success" : "neutral",
        label: `Staff profile ${humanizeCode(m.staffState).toLowerCase()}`,
      }}
      back={{ href: "/staff/capabilities", label: "Back to staff members" }}
    >
      {view.identitiesRead ? null : (
        <Alert tone="warning" role="status">
          Email addresses could not be read right now.
        </Alert>
      )}
      <Block title="Staff member">
        <KeyValues
          items={[
            ["Name", m.displayName ?? "Not provided"],
            ["Email", m.email ?? "Not available"],
            ["Account", humanizeCode(m.accountState)],
            ["Staff profile", humanizeCode(m.staffState)],
          ]}
        />
      </Block>
      <Block title="Permissions">
        <BoundNotice complete={view.grantsComplete} noun="grants" />
        {standing.length === 0 ? (
          <p className="st-emd">No permission is granted now.</p>
        ) : (
          <ItemList label="Permissions granted now">
            {standing.map((grant) => (
              <GrantItem key={grant.id} grant={grant} member={m.name} />
            ))}
          </ItemList>
        )}
        {ended.length === 0 ? null : (
          <Disclosure
            summary={`Ended and inactive permissions (${ended.length})`}
          >
            <ItemList label="Ended and inactive permissions">
              {ended.map((grant) => (
                <GrantItem key={grant.id} grant={grant} member={m.name} />
              ))}
            </ItemList>
          </Disclosure>
        )}
        <TechnicalDetails
          items={[
            ["Staff member", m.userId],
            ...view.grants.map(
              (grant) =>
                [
                  capabilityLabel(grant.capability),
                  `${grant.capability} · grant ${grant.id}${
                    grant.expiresAt === null
                      ? ""
                      : ` · expires ${grant.expiresAt}`
                  }`,
                ] as const,
            ),
          ]}
        />
      </Block>
      <Block title="Grant a permission">
        {view.canGrant ? (
          <>
            <BoundNotice
              complete={view.capabilitiesComplete}
              noun="capabilities"
            />
            <BoundNotice
              complete={view.jurisdictionsComplete}
              noun="jurisdictions"
            />
            <GrantCapabilityForm
              member={m.userId}
              capabilities={choices}
              jurisdictions={view.jurisdictions}
            />
          </>
        ) : (
          <Alert tone="information" role="status">
            {m.isYou
              ? "You cannot grant capabilities to yourself. Another staff member with capability administration must do it."
              : "Capabilities can be granted only to an active User with an active staff profile."}
          </Alert>
        )}
      </Block>
      <Block title="Sessions">
        <NotAvailableYet reason="a staff member's sign-in sessions, and who may end them, wait for a decision." />
      </Block>
    </RecordPanel>
  );
}
