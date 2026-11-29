export default function Loading() {
  return (
    <div className="rz rz-site">
      <div className="app-scroll">
        <section className="wrap rz-state" aria-busy="true">
          <p className="sr-only" role="status">
            Loading...
          </p>
          <div className="sk rz-state__sk rz-state__sk--title" />
          <div className="sk rz-state__sk" />
          <div className="sk rz-state__sk rz-state__sk--short" />
          <div className="sk rz-state__sk rz-state__sk--block" />
        </section>
      </div>
    </div>
  );
}
