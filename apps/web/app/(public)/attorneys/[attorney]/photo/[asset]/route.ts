// An attorney's profile photo (DEV-001 pass 5, Feature 4).
//
// GET only, at /attorneys/<attorney>/photo/<sha256>.<png|jpg|webp>: a photo
// the database answers as public (published, and the attorney publicly
// listed) is cached privately and revalidated on every load with a strong
// ETag of its digest; one it answers as private (its owner or a reviewer who
// may see the profile) is never stored; anything else is not found. The
// image type comes from a fixed table; next.config.ts sends the sandboxing,
// no-sniff, no-framing and same-origin resource headers. An unavailable read
// writes one log line with the fixed outcome only, never an id, a digest or
// bytes.

import { logRequestEvent } from "../../../../../../src/infrastructure/observability/request-log.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { attorneyPhoto } from "../../../../../../src/presentation/attorney-photo-delivery.ts";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: {
    readonly params: Promise<{
      readonly attorney: string;
      readonly asset: string;
    }>;
  },
): Promise<Response> {
  const { attorney, asset } = await context.params;
  const answer = await attorneyPhoto(
    request,
    attorney,
    asset,
    ATTORNEY_PHOTO_SOURCES,
  );
  if (answer.outcome === "unavailable") {
    await logRequestEvent("warn", "attorney_photo.unavailable", {
      route: "/attorneys/[attorney]/photo/[asset]",
      outcome: answer.outcome,
    });
  }
  return answer.response;
}
