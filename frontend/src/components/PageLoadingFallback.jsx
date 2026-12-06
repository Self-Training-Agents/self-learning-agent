/**
 * Accessible dark-slate Suspense fallback rendered while a lazy route chunk loads.
 */
function PageLoadingFallback({ pageName = "page" }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={`Loading ${pageName}`}
      className="max-w-6xl mx-auto space-y-6 animate-pulse"
    >
      <span className="sr-only">Loading {pageName}...</span>

      <div className="space-y-2">
        <div className="h-8 w-56 rounded-lg bg-slate-800/80" />
        <div className="h-4 w-80 max-w-full rounded bg-slate-800/60" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((item) => (
          <div
            key={item}
            className="h-28 rounded-xl border border-slate-800 bg-slate-900 p-5 space-y-3"
          >
            <div className="h-3.5 w-24 rounded bg-slate-800" />
            <div className="h-7 w-16 rounded bg-slate-800" />
          </div>
        ))}
      </div>

      <div className="h-48 rounded-xl border border-slate-800 bg-slate-900 p-6 space-y-3">
        <div className="h-5 w-44 rounded bg-slate-800" />
        <div className="h-4 w-full rounded bg-slate-800/70" />
        <div className="h-4 w-3/4 rounded bg-slate-800/60" />
      </div>
    </div>
  );
}

export default PageLoadingFallback;
