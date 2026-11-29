export default function NotFound() {
  return (
    <>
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
              <p className="lbl-sm">404</p>
              <h1 className="h2" id="state-title">
                Page not found
              </h1>
              <p className="body muted">The requested page does not exist.</p>
              <div className="row rz-state__acts">
                <a className="btn btn-ink" href="/">
                  Return to the home page
                </a>
                <a className="btn btn-line" href="/help">
                  Get help
                </a>
              </div>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
