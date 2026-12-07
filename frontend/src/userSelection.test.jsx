import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import Chat from "./Chat";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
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

describe("Shared user selection & stale response protection", () => {
  it("defaults to demo_user, syncs global sidebar user switcher across all pages, and drops stale prior-user responses", async () => {
    const user = userEvent.setup();
    let resolveDemoMemories;
    let delayDemoMemories = false;

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url) => {
        const target = String(url);
        if (target.endsWith("/health")) {
          return jsonResponse({ status: "healthy", database: "connected" });
        }
        if (target.endsWith("/memories/demo_user")) {
          if (delayDemoMemories) {
            return new Promise((resolve) => {
              resolveDemoMemories = resolve;
            });
          }
          return jsonResponse({
            user_id: "demo_user",
            count: 1,
            memories: [
              {
                id: 1,
                content: "Demo user memory item.",
                type: "preference",
                scope: "coding",
                created_at: "2026-12-01T10:00:00Z",
                updated_at: "2026-12-01T10:00:00Z",
              },
            ],
          });
        }
        if (target.endsWith("/memories/alice")) {
          return jsonResponse({
            user_id: "alice",
            count: 2,
            memories: [
              {
                id: 101,
                content: "Alice prefers Python for ML.",
                type: "preference",
                scope: "ml",
                created_at: "2026-12-02T10:00:00Z",
                updated_at: "2026-12-02T10:00:00Z",
              },
              {
                id: 102,
                content: "Alice builds React dashboards.",
                type: "skill",
                scope: "frontend",
                created_at: "2026-12-02T11:00:00Z",
                updated_at: "2026-12-02T11:00:00Z",
              },
            ],
          });
        }
        if (target.endsWith("/memories/bob")) {
          return jsonResponse({
            user_id: "bob",
            count: 1,
            memories: [
              {
                id: 201,
                content: "Bob writes Go services.",
                type: "skill",
                scope: "backend",
                created_at: "2026-12-03T10:00:00Z",
                updated_at: "2026-12-03T10:00:00Z",
              },
            ],
          });
        }
        if (target.endsWith("/learning/history")) {
          return jsonResponse({
            statistics: {
              total_interactions: 12,
              positive_feedback: 4,
              negative_feedback: 1,
              total_proposals: 1,
              accepted_proposals: 1,
              rejected_proposals: 0,
              inconclusive_proposals: 0,
              active_rules_count: 1,
            },
            active_guidance: ["Verify preference context."],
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
          return jsonResponse({ user_id: "alice", session_id: "s1", count: 0, messages: [] });
        }
        throw new Error(`Unexpected URL: ${target}`);
      });

    render(<App />);

    // Default user is demo_user
    const sidebarInput = screen.getByLabelText("Active profile");
    expect(sidebarInput).toHaveValue("demo_user");
    expect(
      await screen.findByText("Memories (demo_user): 1 | Refined: 0", {}, { timeout: 4000 })
    ).toBeInTheDocument();

    // Switch user from global sidebar control while on Dashboard
    await user.clear(sidebarInput);
    await user.type(sidebarInput, "alice");
    await user.click(screen.getByRole("button", { name: "Apply active profile" }));

    expect(
      await screen.findByText("Memories (alice): 2 | Refined: 0")
    ).toBeInTheDocument();
    expect(screen.getByText("Alice prefers Python for ML.")).toBeInTheDocument();

    // Chat displays User: alice
    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    await user.click(nav.querySelector("button:nth-child(2)")); // Chat
    expect(
      await screen.findByText("User: alice", {}, { timeout: 4000 })
    ).toBeInTheDocument();

    // Evaluation displays Stored Memories (alice)
    await user.click(nav.querySelector("button:nth-child(3)")); // Evaluation
    expect(
      await screen.findByText("Stored Memories (alice)", {}, { timeout: 4000 })
    ).toBeInTheDocument();

    // Learning History uses alice
    await user.click(nav.querySelector("button:nth-child(5)")); // Learning History
    expect(
      await screen.findByText("Alice prefers Python for ML.", {}, { timeout: 4000 })
    ).toBeInTheDocument();

    // Memory uses alice AND switching back to demo_user (slow) then rapidly to bob drops stale demo_user response
    await user.click(nav.querySelector("button:nth-child(4)")); // Memory
    expect(
      await screen.findByRole(
        "heading",
        { level: 1, name: "Agent Memory" },
        { timeout: 4000 }
      )
    ).toBeInTheDocument();
    expect(
      await screen.findByText("Alice prefers Python for ML.", {}, { timeout: 4000 })
    ).toBeInTheDocument();

    delayDemoMemories = true;
    const memoryUserInput = screen.getByLabelText("User ID");
    await user.clear(memoryUserInput);
    await user.type(memoryUserInput, "demo_user");
    await user.click(screen.getByRole("button", { name: "Switch" }));

    await waitFor(() => {
      expect(typeof resolveDemoMemories).toBe("function");
    });

    // Switch quickly to bob before demo_user resolves
    await user.clear(sidebarInput);
    await user.type(sidebarInput, "bob");
    await user.click(screen.getByRole("button", { name: "Apply active profile" }));

    expect(await screen.findByText("Bob writes Go services.")).toBeInTheDocument();

    // Resolve stale demo_user response late -> bob must remain displayed cleanly
    resolveDemoMemories(
      jsonResponse({
        user_id: "demo_user",
        count: 1,
        memories: [
          {
            id: 999,
            content: "STALE DEMO MEMORY SHOULD NOT RENDER",
            type: "preference",
            scope: "general",
            created_at: "2026-12-01T10:00:00Z",
            updated_at: "2026-12-01T10:00:00Z",
          },
        ],
      })
    );

    await waitFor(() => {
      expect(screen.getByText("Bob writes Go services.")).toBeInTheDocument();
    });
    expect(
      screen.queryByText("STALE DEMO MEMORY SHOULD NOT RENDER")
    ).not.toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\/memories\/alice$/),
      expect.objectContaining({ headers: expect.any(Object) })
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\/memories\/bob$/),
      expect.objectContaining({ headers: expect.any(Object) })
    );
  }, 15000);

  it("isolates Chat sessions and messages strictly per userId even when userId prop updates directly", async () => {
    const user = userEvent.setup();
    localStorage.setItem("agent_active_session_id_demo_user", "sess_demo_only");
    localStorage.setItem("agent_active_session_id_alice", "sess_alice_only");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const target = String(url);
      if (target.endsWith("/sessions/demo_user/sess_demo_only")) {
        return jsonResponse({
          user_id: "demo_user",
          session_id: "sess_demo_only",
          count: 1,
          messages: [{ role: "assistant", content: "Welcome back Demo." }],
        });
      }
      if (target.endsWith("/sessions/alice/sess_alice_only")) {
        return jsonResponse({
          user_id: "alice",
          session_id: "sess_alice_only",
          count: 1,
          messages: [{ role: "assistant", content: "Welcome back Alice." }],
        });
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const { rerender } = render(<Chat userId="demo_user" />);
    expect(await screen.findByText("Welcome back Demo.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Chat message input"), "Demo draft");

    // Switching prop to alice loads alice's isolated session & clears Demo draft/messages
    rerender(<Chat userId="alice" />);
    expect(await screen.findByText("Welcome back Alice.")).toBeInTheDocument();
    expect(screen.queryByText("Welcome back Demo.")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Chat message input")).toHaveValue("");

    // Switching back restores Demo persisted session cleanly without Alice's message
    rerender(<Chat userId="demo_user" />);
    expect(await screen.findByText("Welcome back Demo.")).toBeInTheDocument();
    expect(screen.queryByText("Welcome back Alice.")).not.toBeInTheDocument();
  });
});
