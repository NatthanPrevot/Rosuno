// The loading boundary of attorney/consultations/history (DEV-001 release 6, pass 17a): shown at
// once while the next page of this segment renders on the server, as
// the attorney workspace's page column, beside the layout's sidebar. It holds no data. No page under this segment answers
// "not found" (the application-shell test 3).

import { AttorneyColumnSkeleton } from "../../../../src/presentation/loading-skeleton.tsx";

export default function Loading() {
  return <AttorneyColumnSkeleton />;
}
