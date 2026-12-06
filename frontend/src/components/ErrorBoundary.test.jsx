import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ErrorBoundary from "./ErrorBoundary";

function Boom({ shouldThrow, secretDetail = "SECRET_DB_DSN_OR_STACK" }) {
  if (shouldThrow) {
    throw new Error(secretDetail);
  }
  return <p>Healthy component content</p>;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ErrorBoundary component", () => {
  it("renders children normally when no render error occurs", () => {
    render(
      <ErrorBoundary pageName="Memory">
        <Boom shouldThrow={false} />
      </ErrorBoundary>
    );

    expect(screen.getByText("Healthy component content")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("catches render errors, shows dark-slate accessible fallback without leaking internal details, and logs diagnostics in dev", () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <ErrorBoundary pageName="Memory">
        <Boom shouldThrow={true} secretDetail="sqlite:///secret/path failed at line 42" />
      </ErrorBoundary>
    );

    const alert = screen.getByRole("alert");
    expect(alert).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Something went wrong" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/loading the Memory view/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Try Again" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Return to Dashboard" })
    ).not.toBeInTheDocument();

    // Must not expose raw error text or stack traces to normal users
    expect(
      screen.queryByText(/sqlite:\/\/\/secret\/path/i)
    ).not.toBeInTheDocument();
    expect(consoleSpy).toHaveBeenCalled();
  });

  it("recovers via Try Again after the error condition is resolved", async () => {
    const user = userEvent.setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onReset = vi.fn();

    let shouldFail = true;
    function ConditionalChild() {
      if (shouldFail) {
        throw new Error("Transient render crash");
      }
      return <p>Recovered successfully</p>;
    }

    render(
      <ErrorBoundary pageName="Chat" onReset={onReset}>
        <ConditionalChild />
      </ErrorBoundary>
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();

    shouldFail = false;
    await user.click(screen.getByRole("button", { name: "Try Again" }));

    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Recovered successfully")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("supports Return to Dashboard action and preserves shell navigation across pages", async () => {
    const user = userEvent.setup();
    vi.spyOn(console, "error").mockImplementation(() => {});

    function ShellHarness() {
      const [page, setPage] = useState("memory");
      return (
        <div>
          <nav aria-label="Shell navigation">
            <button type="button" onClick={() => setPage("dashboard")}>
              Dashboard
            </button>
            <button type="button" onClick={() => setPage("memory")}>
              Memory
            </button>
          </nav>
          <ErrorBoundary
            pageName={page === "dashboard" ? "Dashboard" : "Memory"}
            resetKey={page}
            onReturnToDashboard={
              page !== "dashboard" ? () => setPage("dashboard") : undefined
            }
          >
            {page === "memory" ? (
              <Boom shouldThrow={true} />
            ) : (
              <p>Dashboard Operational</p>
            )}
          </ErrorBoundary>
        </div>
      );
    }

    render(<ShellHarness />);

    // Memory crashes while shell navigation stays rendered and usable
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "Shell navigation" })
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Return to Dashboard" })
    );

    expect(screen.getByText("Dashboard Operational")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Switching back to Memory shows fallback cleanly, and switching via nav resets it
    await user.click(screen.getByRole("button", { name: "Memory" }));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dashboard" }));
    expect(screen.getByText("Dashboard Operational")).toBeInTheDocument();
  });
});
