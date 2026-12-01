// The loading boundary of client/notifications (DEV-001 release 6, pass 17a): shown at
// once while the next page of this segment renders on the server, as
// the client account's page column, beside the layout's navigation. It holds no data. No page under this segment answers
// "not found" (the application-shell test 3).

import { ClientColumnSkeleton } from "../../../src/presentation/loading-skeleton.tsx";

export default function Loading() {
  return <ClientColumnSkeleton />;
}
