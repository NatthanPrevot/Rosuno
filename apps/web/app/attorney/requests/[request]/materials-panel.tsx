// The client's booking materials on one accepted Request (DEV-001; a server
// module the request page draws once the Request is accepted).

import { resolveRequestMaterials } from "../../../../src/application/request-materials.ts";
import { ATTORNEY_MATERIAL_SOURCES } from "../../../../src/infrastructure/workspaces/request-materials-adapter.ts";
import { AttestForm, OpenMaterial } from "./materials-forms.tsx";

// DEV-001 (booking materials): what the client added to the booking, shown
// only after the attorney accepted the request, only while the platform's
// disclosure switch is set and the attorney has recorded the confirmation the
// platform requires. The database decides and audits every opening.
export async function ClientMaterials({
  requestId,
}: {
  readonly requestId: string;
}) {
  const view = await resolveRequestMaterials(
    ATTORNEY_MATERIAL_SOURCES,
    requestId,
  );
  if (view.status !== "ready") {
    return (
      <p className="sm muted aw-priv-note">
        {view.status === "not-found"
          ? "No client materials are available for this request."
          : "The client’s materials can’t be shown right now."}
      </p>
    );
  }
  if (view.state === "locked") {
    return (
      <p className="sm muted aw-priv-note">
        The client’s note, voice memo and documents are not available to
        attorneys yet.
      </p>
    );
  }
  if (view.state === "attestation_required") {
    return (
      <div className="stack l-g10">
        <p className="sm muted aw-priv-note">
          Before the client’s note, voice memo and documents are shown, the
          platform requires your confirmation.
        </p>
        {view.version === null ? null : (
          <AttestForm requestId={requestId} version={view.version} />
        )}
      </div>
    );
  }
  if (view.materials.length === 0) {
    return (
      <p className="sm muted aw-priv-note">
        The client added no note, voice memo or documents.
      </p>
    );
  }
  return (
    <div className="stack l-g10">
      {view.materials.map((material) =>
        material.kind === "message" ? (
          <p className="sm" key="message">
            {material.body}
          </p>
        ) : material.kind === "voice_memo" ? (
          <OpenMaterial
            key={material.resourceId}
            requestId={requestId}
            resourceId={material.resourceId}
            kind="voice_memo"
            label={
              material.durationSeconds === null
                ? "Voice memo"
                : `Voice memo · ${material.durationSeconds} seconds`
            }
          />
        ) : (
          <OpenMaterial
            key={material.resourceId}
            requestId={requestId}
            resourceId={material.resourceId}
            kind="intake_document"
            label={`${material.mimeType === "application/pdf" ? "PDF" : "Image"} document`}
          />
        ),
      )}
    </div>
  );
}
