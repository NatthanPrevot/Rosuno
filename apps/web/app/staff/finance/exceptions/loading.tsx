// The loading boundary of staff/finance/exceptions (DEV-001 release 6, pass 17a): shown at
// once while the next page of this segment renders on the server, as
// the staff page, inside the layout's sidebar and page column. It holds no data. No page under this segment answers
// "not found" (the application-shell test 3).

import { StaffPageSkeleton } from "../../../../src/presentation/loading-skeleton.tsx";

export default function Loading() {
  return <StaffPageSkeleton />;
}
