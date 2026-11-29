"use client";

type SegmentFallbackProps = {
  readonly retry: () => void;
};

// Fixed, generic text only. The thrown value is never read, so messages,
// stacks, digests, and identifiers cannot reach the page. Recovery is one
// Next.js retry per explicit click; nothing retries automatically.
// DEV-001 pass 3 (N-P1): drawn in the design's site frame (SharedStates).
export default function ErrorBoundary({ retry }: SegmentFallbackProps) {
  return (
    <div className="rz rz-site">
      <div className="app-scroll">
        <header className="rz-site-header">
          <div className="wrap nav">
            <a className="brand" href="/" aria-label="Rosuno home">
              <span className="mark" aria-hidden="true" />
              rosuno
            </a>
          </div>
        </header>
        <section className="wrap rz-state" aria-labelledby="state-title">
          <div className="panel rz-state__panel">
            <h1 className="h2" id="state-title">
              Something went wrong
            </h1>
            <p className="body muted">
              This request could not be completed. Please try again.
            </p>
            <div className="row rz-state__acts">
              <button type="button" onClick={() => retry()}>
                Try again
              </button>
              <a className="btn btn-line" href="/">
                Return to the home page
              </a>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
