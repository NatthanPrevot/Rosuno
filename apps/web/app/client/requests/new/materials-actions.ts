"use server";

// The client's booking documents (DEV-001; the optional documents of a Talk
// Now or scheduled booking, kept with the client's own legal matter).
//
// Each action hands the submitted form and this request's trusted sources to
// the booking materials use case; the server measures and recognizes the
// bytes, the database derives the client from the request's own session and
// decides again that the matter is the client's own and still a draft.
// Next.js accepts these only as POST requests and applies its Server Action
// origin checks.

import { revalidatePath } from "next/cache";

import {
  clientDocumentAccess,
  removeIntakeDocument,
  uploadIntakeDocument,
  type DocumentActionState,
  type MaterialAccessState,
} from "../../../../src/application/request-materials.ts";
import { CLIENT_MATERIAL_SOURCES } from "../../../../src/infrastructure/workspaces/request-materials-adapter.ts";

export async function uploadIntakeDocumentAction(
  _previous: DocumentActionState,
  formData: FormData,
): Promise<DocumentActionState> {
  const state = await uploadIntakeDocument(CLIENT_MATERIAL_SOURCES, formData);
  if (state.status === "saved") {
    revalidatePath("/client/requests/new");
  }
  return state;
}

export async function openIntakeDocumentAction(
  _previous: MaterialAccessState,
  formData: FormData,
): Promise<MaterialAccessState> {
  return clientDocumentAccess(CLIENT_MATERIAL_SOURCES, formData);
}

export async function removeIntakeDocumentAction(
  _previous: DocumentActionState,
  formData: FormData,
): Promise<DocumentActionState> {
  const state = await removeIntakeDocument(CLIENT_MATERIAL_SOURCES, formData);
  if (state.status === "removed") {
    revalidatePath("/client/requests/new");
  }
  return state;
}
