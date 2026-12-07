// Break-glass access: the read-only view (MVP-001 S11; PS-A6 section 2 rule
// 7).
//
// Rendered on the server for every request. The step-up gate comes first
// (aal2); the database then answers only for the caller's own grant that is
// active now, for exactly the Consultation it names, and records one audit
// event with the grant's identifier for each opening. The page shows what
// the participants see, read-only: the Consultation's record (state,
// scheduled times, outcome), its Messages and its documents' metadata (no
// document content is available here). There is no form and no link to any
// change. Any other grant (another staff member's, one requested, expired or
// revoked, an unknown or malformed id) gets one fixed message.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, the record panel): the
// design's record panel holding the read-only Consultation record, its
// Messages and its documents' metadata, with the access note and its end as
// the key fact. Still no change, no document content and no link onward.

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { resolveBreakGlassAccess } from "../../../../src/application/break-glass.ts";
import { BREAK_GLASS_SOURCES } from "../../../../src/infrastructure/privacy/privacy-adapter.ts";
import { outcomeLabelOf } from "../../../../src/presentation/completion-labels.ts";
import { consultationStateText } from "../../../../src/presentation/consultation-labels.ts";
import { Alert, AppLink } from "../../../../src/presentation/design-system.tsx";
import {
  documentSizeText,
  documentTypeLabel,
} from "../../../../src/presentation/document-tile.tsx";
import {
  LocalTime,
  LocalZoneLabel,
} from "../../../../src/presentation/local-time.tsx";
import {
  BREAK_GLASS_ACCESS_NOTE,
  BREAK_GLASS_NOT_ACTIVE,
  BREAK_GLASS_STAFF_REQUIRED,
  PARTICIPANT_ROLE_LABELS,
  SHARING_LABELS,
} from "../../../../src/presentation/privacy-labels.ts";
import { modalityText } from "../../../../src/presentation/request-labels.ts";
import { TechnicalDetails } from "../../../../src/presentation/staff-record.tsx";
import {
  Block,
  DenyCard,
  KeyFact,
  KeyValues,
  RecordPanel,
  Timeline,
} from "../../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../../account/gate.ts";
import { BackLink, refusalPage, StaffFrame } from "../../frame.tsx";

export const metadata: Metadata = {
  title: "Break-glass view",
  robots: { index: false, follow: false },
};

// DEV-001 pass 16c: every time in the viewer's own zone.
const timeOrNone = (value: string | null): ReactNode =>
  value === null ? "None" : <LocalTime at={value} />;

const BACK = { href: "/staff/break-glass", label: "Break-glass access" };

export default async function BreakGlassViewPage({
  params,
}: {
  readonly params: Promise<{ readonly grant: string }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/break-glass/[grant]", params);
  const { grant } = await params;
  const view = await resolveBreakGlassAccess(BREAK_GLASS_SOURCES, grant);
  if (view.status === "not-active") {
    return (
      <StaffFrame title="Break-glass view">
        <BackLink href={BACK.href}>{BACK.label}</BackLink>
        <DenyCard pill="Not available" tone="warning" role="status">
          {BREAK_GLASS_NOT_ACTIVE}
        </DenyCard>
      </StaffFrame>
    );
  }
  if (view.status === "denied") {
    // The surface needs an active Staff Profile, not a capability.
    return (
      <StaffFrame title="Break-glass view not available">
        <DenyCard
          pill="No access"
          tone="warning"
          role="status"
          links={
            <AppLink className="btn btn-line btn-sm" href="/staff">
              Go to Dashboard
            </AppLink>
          }
        >
          {BREAK_GLASS_STAFF_REQUIRED}
        </DenyCard>
      </StaffFrame>
    );
  }
  if (view.status !== "ready") {
    return refusalPage(
      view,
      "/staff/break-glass/[grant]",
      "Break-glass view",
      params,
    );
  }
  const record = view.consultation;
  const rows: [string, ReactNode][] = [
    ["State", consultationStateText(record.state)],
    [
      "Kind",
      record.requestPath === "instant"
        ? "Talk Now"
        : record.requestPath === "scheduled"
          ? "Scheduled"
          : "Not recognised",
    ],
    ["Modality", modalityText(record.modality)],
    [
      "Duration",
      record.durationMinutes === null
        ? "Not recorded"
        : `${record.durationMinutes} minutes`,
    ],
    ["Scheduled start", timeOrNone(record.scheduledStartAt)],
    ["Scheduled end", timeOrNone(record.scheduledEndAt)],
    ["Started", timeOrNone(record.startedAt)],
    ["Ended", timeOrNone(record.endedAt)],
    [
      "Outcome",
      record.outcomeCode === null
        ? "None"
        : (outcomeLabelOf(record.outcomeCode) ?? "Outcome not recognised"),
    ],
  ];
  return (
    <RecordPanel
      titleId="staff-configuration-title"
      title="Break-glass view"
      sub={
        <>
          {"Read-only · "}
          <LocalZoneLabel prefix="times in" />
        </>
      }
      pill={{ tone: "warning", label: "Break-glass access" }}
      back={BACK}
    >
      <KeyFact
        label="This access ends"
        value={<LocalTime at={record.expiresAt} />}
        attention
      />
      <Block>
        <Alert tone="warning" title="Break-glass access" role="status">
          {`${BREAK_GLASS_ACCESS_NOTE} This access ends `}
          <LocalTime at={record.expiresAt} />.
        </Alert>
      </Block>
      <Block title="Consultation record">
        <KeyValues items={rows} />
        <TechnicalDetails
          items={[
            ["Consultation", record.consultationId],
            ["State", record.state],
            ["Kind", record.requestPath],
            ["Modality", record.modality],
          ]}
        />
      </Block>
      <Block title="Messages">
        {record.olderMessagesNotShown ? (
          <p className="st-emd">Only the most recent messages are shown.</p>
        ) : null}
        <Timeline
          items={record.messages.map((message) => ({
            key: message.id,
            at: (
              <>
                {`${PARTICIPANT_ROLE_LABELS[message.senderRole]}, `}
                <LocalTime at={message.sentAt} />
              </>
            ),
            text: message.body,
          }))}
          none="There are no messages."
        />
      </Block>
      <Block title="Documents">
        {record.olderDocumentsNotShown ? (
          <p className="st-emd">Only the most recent documents are shown.</p>
        ) : null}
        {record.documents.length === 0 ? (
          <p className="st-emd">There are no documents.</p>
        ) : (
          record.documents.map((document) => (
            <div key={document.id} className="st-subcard">
              <KeyValues
                items={[
                  ["Uploaded by", PARTICIPANT_ROLE_LABELS[document.uploadedBy]],
                  ["Version", document.versionLabel ?? "None"],
                  ["Type", documentTypeLabel(document.mimeType ?? null)],
                  [
                    "Size",
                    documentSizeText(document.byteSize ?? null) ?? "Unknown",
                  ],
                  [
                    "Uploaded",
                    <LocalTime key="uploaded" at={document.createdAt} />,
                  ],
                  ["Sharing", SHARING_LABELS[document.sharing]],
                ]}
              />
            </div>
          ))
        )}
      </Block>
    </RecordPanel>
  );
}
