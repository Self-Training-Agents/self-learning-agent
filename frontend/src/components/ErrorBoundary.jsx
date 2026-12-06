import { Component, Fragment } from "react";

/**
 * Reusable React Error Boundary that catches render and lifecycle failures,
 * renders a dark-slate recovery UI without leaking sensitive technical details,
 * and supports Retry, Return to Dashboard, and resetKey-based recovery.
 */
class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      attempt: 0,
      prevResetKey: props.resetKey,
    };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  static getDerivedStateFromProps(nextProps, prevState) {
    if (nextProps.resetKey !== prevState.prevResetKey) {
      return {
        hasError: false,
        prevResetKey: nextProps.resetKey,
      };
    }
    return null;
  }

  componentDidCatch(error, errorInfo) {
    if (import.meta.env.DEV) {
      console.error("[ErrorBoundary]", {
        scope: this.props.pageName || "Application",
        error,
        componentStack: errorInfo?.componentStack,
      });
    }
    this.props.onError?.(error, errorInfo);
  }

  handleTryAgain = () => {
    this.setState((prevState) => ({
      hasError: false,
      attempt: prevState.attempt + 1,
    }));
    this.props.onReset?.();
  };

  handleReturnToDashboard = () => {
    this.setState((prevState) => ({
      hasError: false,
      attempt: prevState.attempt + 1,
    }));
    this.props.onReturnToDashboard?.();
  };

  render() {
    if (this.state.hasError) {
      const {
        fullScreen = false,
        onReturnToDashboard,
        pageName,
      } = this.props;

      const wrapperClass = fullScreen
        ? "min-h-screen bg-slate-950 text-white flex items-center justify-center p-4 sm:p-6"
        : "max-w-3xl mx-auto py-8 sm:py-12";

      const ringOffsetClass = fullScreen
        ? "focus-visible:ring-offset-slate-950"
        : "focus-visible:ring-offset-slate-900";

      return (
        <div className={wrapperClass}>
          <section
            role="alert"
            aria-labelledby="error-boundary-title"
            className="w-full rounded-xl border border-slate-800 bg-slate-900 p-6 sm:p-8 shadow-sm text-left space-y-5"
          >
            <div className="flex items-start gap-4">
              <div
                className="w-10 h-10 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 flex items-center justify-center shrink-0"
                aria-hidden="true"
              >
                <svg
                  className="w-5 h-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="M12 9v2m0 4h.01M5.062 19h13.876c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.33 16c-.77 1.333.192 3 1.732 3z"
                  />
                </svg>
              </div>

              <div className="min-w-0 space-y-1.5">
                <h1
                  id="error-boundary-title"
                  className="text-xl sm:text-2xl font-bold text-white"
                >
                  Something went wrong
                </h1>
                <p className="text-sm text-slate-300 leading-relaxed">
                  {pageName
                    ? `An unexpected problem occurred while loading the ${pageName} view.`
                    : "An unexpected problem occurred while rendering this view."}{" "}
                  Your saved memories and backend data were not affected.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={this.handleTryAgain}
                className={`px-4 py-2 rounded-lg text-sm font-semibold bg-teal-600 hover:bg-teal-500 text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 ${ringOffsetClass}`}
              >
                Try Again
              </button>

              {typeof onReturnToDashboard === "function" && (
                <button
                  type="button"
                  onClick={this.handleReturnToDashboard}
                  className={`px-4 py-2 rounded-lg text-sm font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2 ${ringOffsetClass}`}
                >
                  Return to Dashboard
                </button>
              )}
            </div>
          </section>
        </div>
      );
    }

    return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
  }
}

export default ErrorBoundary;
