// Loading placeholders for the workspaces' route segments (DEV-001 release
// 6, pass 17a; the owner's directive: targeted pending states and loading
// placeholders).
//
// A segment's loading boundary (its loading.tsx) shows one of these at once
// while the next page of that segment renders on the server, inside the
// area's persistent shell (the attorney sidebar, the client navigation, the
// staff sidebar), so a click answers immediately instead of leaving the old
// page on screen with no sign. They hold no data, no words but a status for
// assistive technology, and no inline style (the Content-Security-Policy
// refuses them): the shapes are the design system's shimmer classes.
//
// No loading boundary sits above a page that can answer "not found" (the
// application-shell test 3: a boundary streams its segment, so the status
// would be sent before the page could answer 404), so these are placed only
// in segments whose pages never do.

function Lines({ count }: { readonly count: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <span key={index} className="skel rz-skel-line" aria-hidden="true" />
      ))}
    </>
  );
}

// The attorney workspace page column (beside the shell's sidebar).
export function AttorneyColumnSkeleton() {
  return (
    <div className="w-main rz-skel" aria-busy="true">
      <header className="w-top">
        <div className="col grow l-g0-minw0">
          <span className="skel rz-skel-title" aria-hidden="true" />
        </div>
      </header>
      <div className="w-body">
        <div className="w-page">
          <div className="w-wrap aw-page rz-skel-stack">
            <p className="sr" role="status">
              Loading…
            </p>
            <span className="skel rz-skel-card" aria-hidden="true" />
            <Lines count={4} />
            <span className="skel rz-skel-card" aria-hidden="true" />
          </div>
        </div>
      </div>
    </div>
  );
}

// The client account page column (beside the shell's navigation).
export function ClientColumnSkeleton() {
  return (
    <div className="cx-main rz-skel" aria-busy="true">
      <div className="cx-head">
        <span className="sk rz-skel-title" aria-hidden="true" />
      </div>
      <div className="cx-body rz-skel-stack">
        <p className="sr-only" role="status">
          Loading…
        </p>
        <span className="sk rz-skel-card" aria-hidden="true" />
        <span className="sk rz-skel-line" aria-hidden="true" />
        <span className="sk rz-skel-line" aria-hidden="true" />
      </div>
    </div>
  );
}

// The staff page (inside the staff shell's page column).
export function StaffPageSkeleton() {
  return (
    <div className="rz-skel rz-skel-stack" aria-busy="true">
      <p className="sr" role="status">
        Loading…
      </p>
      <span className="skel rz-skel-title" aria-hidden="true" />
      <span className="skel rz-skel-card" aria-hidden="true" />
      <Lines count={6} />
    </div>
  );
}
