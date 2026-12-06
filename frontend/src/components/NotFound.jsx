/**
 * Accessible dark-slate fallback screen for unsupported client-side routes.
 */
function NotFound({ pathname = "/", onReturnToDashboard }) {
  return (
    <div className="max-w-3xl mx-auto py-8 sm:py-12">
      <section
        aria-labelledby="not-found-title"
        className="w-full rounded-xl border border-slate-800 bg-slate-900 p-6 sm:p-8 shadow-sm text-left space-y-5"
      >
        <div className="flex items-start gap-4">
          <div
            className="w-10 h-10 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 flex items-center justify-center shrink-0 font-mono text-sm font-bold"
            aria-hidden="true"
          >
            404
          </div>

          <div className="min-w-0 space-y-1.5">
            <h1
              id="not-found-title"
              className="text-xl sm:text-2xl font-bold text-white"
            >
              Page not found
            </h1>
            <p className="text-sm text-slate-300 leading-relaxed">
              The route{" "}
              <code className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-teal-300 font-mono text-xs break-all">
                {pathname}
              </code>{" "}
              does not match any page in this application.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-800">
          <button
            type="button"
            onClick={onReturnToDashboard}
            className="px-4 py-2 rounded-lg text-sm font-semibold bg-teal-600 hover:bg-teal-500 text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
          >
            Return to Dashboard
          </button>
        </div>
      </section>
    </div>
  );
}

export default NotFound;
