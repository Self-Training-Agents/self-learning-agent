import { Suspense, lazy } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ErrorBoundary from "./components/ErrorBoundary";
import PageLoadingFallback from "./components/PageLoadingFallback";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Lazy loading fallback & ErrorBoundary integration", () => {
  it("renders PageLoadingFallback with accessible status semantics", () => {
    render(<PageLoadingFallback pageName="Evaluation" />);

    const status = screen.getByRole("status", { name: "Loading Evaluation" });
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(screen.getByText("Loading Evaluation...")).toBeInTheDocument();
  });

  it("displays Suspense fallback while a lazy page resolves, then renders the loaded component", async () => {
    let resolveChunk;
    const LazyPage = lazy(
      () =>
        new Promise((resolve) => {
          resolveChunk = resolve;
        })
    );

    render(
      <ErrorBoundary pageName="Memory">
        <Suspense fallback={<PageLoadingFallback pageName="Memory" />}>
          <LazyPage />
        </Suspense>
      </ErrorBoundary>
    );

    expect(
      screen.getByRole("status", { name: "Loading Memory" })
    ).toBeInTheDocument();

    resolveChunk({
      default: function LoadedMemory() {
        return <h1>Loaded Lazy Memory</h1>;
      },
    });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Loaded Lazy Memory" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("catches failed lazy chunk imports in ErrorBoundary and recovers via Try Again", async () => {
    const user = userEvent.setup();
    vi.spyOn(console, "error").mockImplementation(() => {});

    let shouldReject = true;
    function getLazyOrRecovered() {
      return lazy(() =>
        shouldReject
          ? Promise.reject(new Error("ChunkLoadError: Loading chunk failed"))
          : Promise.resolve({
              default: function RecoveredView() {
                return <h1>Recovered Lazy View</h1>;
              },
            })
      );
    }

    function LazyHarness() {
      const Target = getLazyOrRecovered();
      return (
        <Suspense fallback={<PageLoadingFallback pageName="Evaluation" />}>
          <Target />
        </Suspense>
      );
    }

    render(
      <ErrorBoundary pageName="Evaluation" onReturnToDashboard={vi.fn()}>
        <LazyHarness />
      </ErrorBoundary>
    );

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Something went wrong" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Return to Dashboard" })).toBeInTheDocument();

    // Verify chunk-level error internals are not leaked into the UI
    expect(screen.queryByText(/ChunkLoadError/i)).not.toBeInTheDocument();

    shouldReject = false;
    await user.click(screen.getByRole("button", { name: "Try Again" }));

    expect(
      await screen.findByRole("heading", { level: 1, name: "Recovered Lazy View" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
