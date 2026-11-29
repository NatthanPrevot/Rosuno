// The directory while it loads (DEV-001 pass 6; the owner's UI/UX design,
// Browse.dc.html loading state): three skeleton cards, marked busy, inside
// the site frame (no header, as the root loading state: the session is not
// known yet). Static presentation only: it reads nothing, holds no attorney
// data and makes no request.

function SkeletonCard() {
  return (
    <div className="acard">
      <div className="sk rz-sk-portrait" />
      <div className="stack l-p18-12-12">
        <div className="sk rz-sk-line rz-sk-w56" />
        <div className="sk rz-sk-line rz-sk-w38" />
        <div className="rz-sk-grid">
          <div className="sk rz-sk-line" />
          <div className="sk rz-sk-line" />
          <div className="sk rz-sk-line" />
          <div className="sk rz-sk-line" />
        </div>
      </div>
    </div>
  );
}

export default function FindAnAttorneyLoading() {
  return (
    <div className="rz rz-site">
      <div className="app-scroll">
        <section className="wrap pg l-pt28 rz-section-end">
          <p className="sr-only" role="status">
            Loading attorneys...
          </p>
          <div
            className="grid3 l-mt18"
            aria-busy="true"
            aria-label="Loading attorneys"
          >
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </div>
        </section>
      </div>
    </div>
  );
}
