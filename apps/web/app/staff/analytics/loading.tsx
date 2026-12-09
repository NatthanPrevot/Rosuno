// The loading boundary of staff/analytics (DEV-001): shown at once while the
// page renders on the server, as the staff page, inside the layout's sidebar
// and page column. It holds no data. No page under this segment answers "not
// found" (the application-shell test 3).

import { StaffPageSkeleton } from "../../../src/presentation/loading-skeleton.tsx";

export default function Loading() {
  return <StaffPageSkeleton />;
}
