// The loading boundary of client/payments/methods (DEV-001): shown at once
// while the next page of this segment renders on the server, as the client
// page. It holds no data. No page under this segment answers "not found" (the
// application-shell test 3).

import { ClientColumnSkeleton } from "../../../../src/presentation/loading-skeleton.tsx";

export default function Loading() {
  return <ClientColumnSkeleton />;
}
