import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import NotFound from "./components/NotFound";
import { getPathForPage, normalizePathname, resolveRoute } from "./routing";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockAppFetch() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    const target = String(url);
    if (target.endsWith("/health")) {
      return jsonResponse({ status: "healthy", database: "connected" });
    }
    if (target.includes("/memories/")) {
      return jsonResponse({
        user_id: "demo_user",
        count: 1,
        memories: [
          {
            id: 1,
            content: "User prefers Java.",
            type: "preference",
            scope: "coding",
            created_at: "2026-12-01T10:00:00Z",
            updated_at: "2026-12-01T10:00:00Z",
          },
        ],
      });
    }
    if (target.endsWith("/learning/history")) {
      return jsonResponse({
        statistics: {
          total_interactions: 5,
          positive_feedback: 2,
          negative_feedback: 1,
          total_proposals: 0,
          accepted_proposals: 0,
          rejected_proposals: 0,
          inconclusive_proposals: 0,
          active_rules_count: 0,
        },
        active_guidance: [],
        proposals: [],
      });
    }
    if (target.includes("/learning/guidance")) {
      return jsonResponse({ total: 0, active_count: 0, guidance: [] });
    }
    if (target.includes("/feedback")) {
      return jsonResponse({ total: 0, stats: { total_feedback: 0 }, feedback: [] });
    }
    if (target.endsWith("/evaluation/retrieval")) {
      return jsonResponse({
        metrics: {
          baseline_success_rate: 53.33,
          contextual_success_rate: 100.0,
          baseline_ir: { k: 3, precision_at_k: 0.4, recall_at_k: 0.5, mrr: 0.5, hit_rate: 0.5 },
          contextual_ir: { k: 3, precision_at_k: 0.9, recall_at_k: 1.0, mrr: 1.0, hit_rate: 1.0 },
        },
        results: [],
      });
    }
    if (target.endsWith("/documents")) {
      return jsonResponse({ count: 0, documents: [] });
    }
    if (target.includes("/sessions/")) {
      return jsonResponse({ user_id: "demo_user", session_id: "s1", count: 0, messages: [] });
    }
    throw new Error(`Unexpected fetch URL: ${target}`);
  });
}

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  window.history.replaceState({}, "", "/");
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  window.history.replaceState({}, "", "/");
});

describe("routing helpers", () => {
  it("normalizes pathnames and resolves supported & unknown routes", () => {
    expect(normalizePathname("/chat/")).toBe("/chat");
    expect(normalizePathname("/")).toBe("/");

    expect(resolveRoute("/")).toEqual({
      page: "dashboard",
      label: "Dashboard",
      path: "/dashboard",
      shouldNormalizeUrl: true,
    });
    expect(resolveRoute("/learning-history/")).toEqual({
      page: "learning",
      label: "Learning History",
      path: "/learning-history",
      shouldNormalizeUrl: true,
    });
    expect(resolveRoute("/unknown/path")).toEqual({
      page: "not_found",
      label: "Page Not Found",
      path: "/unknown/path",
      shouldNormalizeUrl: false,
    });

    expect(getPathForPage("learning")).toBe("/learning-history");
    expect(getPathForPage("evaluation")).toBe("/evaluation");
  });

  it("renders NotFound view and invokes Return to Dashboard callback", async () => {
    const user = userEvent.setup();
    const onReturn = vi.fn();

    render(<NotFound pathname="/bad-route" onReturnToDashboard={onReturn} />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Page not found" })
    ).toBeInTheDocument();
    expect(screen.getByText("/bad-route")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Return to Dashboard" })
    );
    expect(onReturn).toHaveBeenCalledTimes(1);
  });
});

describe("App URL-synchronized navigation", () => {
  it("normalizes / to /dashboard and updates URL & aria-current when navigating", async () => {
    const user = userEvent.setup();
    mockAppFetch();
    window.history.replaceState({}, "", "/");

    render(<App />);

    expect(window.location.pathname).toBe("/dashboard");
    expect(
      await screen.findByRole(
        "heading",
        { level: 1, name: "Agent Dashboard" },
        { timeout: 4000 }
      )
    ).toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(nav.querySelector('[aria-current="page"]')).toHaveTextContent("Dashboard");

    await user.click(nav.querySelector("button:nth-child(4)")); // Memory
    expect(window.location.pathname).toBe("/memory");
    expect(
      await screen.findByRole(
        "heading",
        { level: 1, name: "Agent Memory" },
        { timeout: 4000 }
      )
    ).toBeInTheDocument();

    // Preserves Chat draft across route switches without remounting
    await user.click(nav.querySelector("button:nth-child(2)")); // Chat
    expect(window.location.pathname).toBe("/chat");
    const chatInput = await screen.findByLabelText(
      "Chat message input",
      {},
      { timeout: 4000 }
    );
    await user.type(chatInput, "Draft message preserved");

    await user.click(nav.querySelector("button:nth-child(5)")); // Learning History
    expect(window.location.pathname).toBe("/learning-history");
    expect(
      await screen.findByRole(
        "heading",
        { level: 1, name: "Learning History" },
        { timeout: 4000 }
      )
    ).toBeInTheDocument();

    await user.click(nav.querySelector("button:nth-child(2)")); // Back to Chat
    expect(screen.getByLabelText("Chat message input")).toHaveValue(
      "Draft message preserved"
    );
  }, 15000);

  it("responds to popstate events and displays Not Found for unsupported URLs", async () => {
    const user = userEvent.setup();
    mockAppFetch();
    window.history.replaceState({}, "", "/missing-view");

    render(<App />);

    expect(window.location.pathname).toBe("/missing-view");
    expect(
      screen.getByRole("heading", { level: 1, name: "Page not found" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Agent Dashboard" })).not.toBeInTheDocument();

    // No sidebar item is incorrectly marked active on unknown routes
    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(nav.querySelector('[aria-current="page"]')).toBeNull();

    // Return to Dashboard works and normalizes URL
    await user.click(screen.getByRole("button", { name: "Return to Dashboard" }));
    expect(window.location.pathname).toBe("/dashboard");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Agent Dashboard" })
    ).toBeInTheDocument();

    // Popstate switches directly to Evaluation without reload
    act(() => {
      window.history.pushState({}, "", "/evaluation");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: /Agent Evaluation & Benchmarks/i,
      })
    ).toBeInTheDocument();
  });
});
