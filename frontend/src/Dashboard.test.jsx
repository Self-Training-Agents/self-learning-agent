import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Dashboard from "./Dashboard";

const SAMPLE_MEMORIES = [
  {
    id: 1,
    content: "User prefers Java for competitive programming.",
    type: "preference",
    scope: "competitive programming",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-02T11:00:00Z",
    last_used_at: "2026-12-03T12:00:00Z",
  },
  {
    id: 2,
    content: "User builds APIs with FastAPI.",
    type: "skill",
    scope: "backend",
    created_at: "2026-12-01T09:00:00Z",
    updated_at: "2026-12-01T09:00:00Z",
    last_used_at: null,
  },
];

const SAMPLE_LEARNING_HISTORY = {
  statistics: {
    total_interactions: 18,
    positive_feedback: 7,
    negative_feedback: 2,
    total_proposals: 4,
    accepted_proposals: 2,
    rejected_proposals: 2,
    active_rules_count: 2,
  },
  active_guidance: [
    "Always check competitive programming preferences for contest queries.",
    "Do not mention unrelated personal hobbies in factual answers.",
  ],
  proposals: [],
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockDashboardFetch({
  healthRes = () => jsonResponse({ status: "healthy", database: "connected" }),
  memoriesRes = () =>
    jsonResponse({
      user_id: "demo_user",
      count: SAMPLE_MEMORIES.length,
      memories: SAMPLE_MEMORIES,
    }),
  learningRes = () => jsonResponse(SAMPLE_LEARNING_HISTORY),
} = {}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    const target = String(url);
    if (target.endsWith("/health")) return healthRes(target);
    if (target.includes("/memories/")) return memoriesRes(target);
    if (target.endsWith("/learning/history")) return learningRes(target);
    throw new Error(`Unexpected fetch URL: ${target}`);
  });
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Dashboard component", () => {
  describe("A. Initial rendering & B. Dashboard statistics", () => {
    it("renders loading state while requests are pending and populates live statistics, guidelines, and activity", async () => {
      let resolveHealth;
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
        const target = String(url);
        if (target.endsWith("/health")) {
          return new Promise((resolve) => {
            resolveHealth = resolve;
          });
        }
        if (target.includes("/memories/")) {
          return Promise.resolve(
            jsonResponse({
              user_id: "demo_user",
              count: SAMPLE_MEMORIES.length,
              memories: SAMPLE_MEMORIES,
            })
          );
        }
        return Promise.resolve(jsonResponse(SAMPLE_LEARNING_HISTORY));
      });

      render(<Dashboard userId="demo_user" interactionCount={5} />);

      expect(
        screen.getByRole("heading", { level: 1, name: "Agent Dashboard" })
      ).toBeInTheDocument();
      expect(screen.getByText("Probing Server...")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Checking..." })
      ).toBeDisabled();
      expect(screen.getAllByText("...")).toHaveLength(5);

      resolveHealth(jsonResponse({ status: "healthy" }));

      expect(
        await screen.findByText("Online & Operational")
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Refresh Dashboard" })
      ).toBeEnabled();

      // KPI cards
      expect(screen.getByText("18")).toBeInTheDocument();
      expect(
        screen.getByText("Persisted conversations • 5 local (demo_user)")
      ).toBeInTheDocument();
      expect(screen.getByText("+7")).toBeInTheDocument();
      expect(screen.getByText("-2")).toBeInTheDocument();
      expect(screen.getByText("4")).toBeInTheDocument();
      expect(screen.getByText("Accepted: 2 | Rejected: 2")).toBeInTheDocument();
      expect(screen.getByText("2")).toBeInTheDocument();
      expect(screen.getByText("Memories (demo_user): 2 | Refined: 1")).toBeInTheDocument();

      // Offline benchmark summary embedded in Guidelines section
      expect(
        screen.getByText(/15 scenarios, 100% contextual vs 53\.33% baseline/i)
      ).toBeInTheDocument();

      // Active guidelines & derived memory events
      expect(
        screen.getByText(
          "Always check competitive programming preferences for contest queries."
        )
      ).toBeInTheDocument();
      expect(screen.getByText("Latest Recall")).toBeInTheDocument();
      expect(screen.getByText("Memory Refined")).toBeInTheDocument();
      expect(screen.getAllByText("Knowledge Acquired")).toHaveLength(2);

      expect(fetchSpy).toHaveBeenCalledWith(expect.stringMatching(/\/health$/));
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringMatching(/\/memories\/demo_user$/),
        expect.objectContaining({ headers: expect.any(Object) })
      );
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringMatching(/\/learning\/history$/),
        expect.objectContaining({ headers: expect.any(Object) })
      );
    });

    it("renders empty states cleanly when backend returns zero memories and zero guidelines", async () => {
      mockDashboardFetch({
        memoriesRes: () =>
          jsonResponse({ user_id: "demo_user", count: 0, memories: [] }),
        learningRes: () =>
          jsonResponse({
            statistics: {
              total_interactions: 0,
              positive_feedback: 0,
              negative_feedback: 0,
              total_proposals: 0,
              accepted_proposals: 0,
              rejected_proposals: 0,
              active_rules_count: 0,
            },
            active_guidance: [],
            proposals: [],
          }),
      });

      render(<Dashboard userId="demo_user" interactionCount={0} />);

      expect(
        await screen.findByText("No active behavioral guidelines yet.")
      ).toBeInTheDocument();
      expect(
        screen.getByText("No knowledge activity recorded yet for demo_user.")
      ).toBeInTheDocument();
      expect(screen.getByText("+0")).toBeInTheDocument();
      expect(screen.getByText("-0")).toBeInTheDocument();
    });

    it("shows unavailable placeholders instead of zeros when learning statistics are missing or null", async () => {
      mockDashboardFetch({
        memoriesRes: () =>
          jsonResponse({ user_id: "demo_user", count: 0, memories: [] }),
        learningRes: () => jsonResponse({ statistics: null, active_guidance: null }),
      });

      render(<Dashboard userId="demo_user" interactionCount={0} />);

      expect(
        await screen.findByText("Online & Operational")
      ).toBeInTheDocument();
      expect(screen.getByText("Learning metrics unavailable")).toBeInTheDocument();
      expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(5);
      expect(screen.queryByText("+0")).not.toBeInTheDocument();
    });
  });

  describe("C. API error & offline isolation behavior", () => {
    it("displays offline state without querying memories or learning history when /health fails", async () => {
      const fetchSpy = mockDashboardFetch({
        healthRes: () => Promise.reject(new Error("Failed to fetch")),
      });

      render(<Dashboard userId="demo_user" interactionCount={2} />);

      expect(
        await screen.findByText("Offline / Unreachable")
      ).toBeInTheDocument();
      expect(
        screen.getByText("Memory feed unavailable while backend is offline.")
      ).toBeInTheDocument();
      expect(screen.getByText("Backend server is currently offline.")).toBeInTheDocument();
      expect(screen.getByText("Accepted: — | Rejected: —")).toBeInTheDocument();
      expect(screen.getByText("Memories (demo_user): —")).toBeInTheDocument();
      expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(5);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("handles HTTP 500 or non-JSON /learning/history failure without showing zeros while keeping memories intact", async () => {
      mockDashboardFetch({
        learningRes: () =>
          Promise.resolve(
            new Response("<html>502 Bad Gateway</html>", { status: 502 })
          ),
      });

      render(<Dashboard userId="demo_user" interactionCount={3} />);

      expect(
        await screen.findByText("Online & Operational")
      ).toBeInTheDocument();
      expect(
        screen.getByText("Failed to load self-learning metrics from backend.")
      ).toBeInTheDocument();
      expect(screen.getByText("Accepted: — | Rejected: —")).toBeInTheDocument();
      expect(screen.getByText("Learning metrics unavailable")).toBeInTheDocument();
      expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(5);

      // Memories section remains unaffected
      expect(
        screen.getByText("Memories (demo_user): 2 | Refined: 1")
      ).toBeInTheDocument();
      expect(screen.getByText("Latest Recall")).toBeInTheDocument();
    });

    it("handles non-JSON /memories failure safely when backend is online without falsely claiming empty activity", async () => {
      mockDashboardFetch({
        memoriesRes: () =>
          Promise.resolve(new Response("not-valid-json", { status: 200 })),
      });

      render(<Dashboard userId="demo_user" interactionCount={1} />);

      expect(
        await screen.findByText("Online & Operational")
      ).toBeInTheDocument();
      expect(
        screen.getByText("Failed to parse memories response.")
      ).toBeInTheDocument();
      expect(
        screen.queryByText("No knowledge activity recorded yet for demo_user.")
      ).not.toBeInTheDocument();
      expect(screen.getByText("Memories (demo_user): —")).toBeInTheDocument();

      // Learning statistics & guidelines remain intact
      expect(screen.getByText("18")).toBeInTheDocument();
      expect(
        screen.getByText(
          "Always check competitive programming preferences for contest queries."
        )
      ).toBeInTheDocument();
    });

    it("surfaces structured backend API error details via parseApiError instead of generic fallbacks", async () => {
      mockDashboardFetch({
        memoriesRes: () =>
          jsonResponse(
            {
              detail: [{ msg: "Invalid user_id character" }],
            },
            400
          ),
        learningRes: () =>
          jsonResponse({ detail: "Learning store read timeout" }, 503),
      });

      render(<Dashboard userId="bad$user" interactionCount={0} />);

      expect(
        await screen.findByText("Invalid user_id character")
      ).toBeInTheDocument();
      expect(
        screen.getByText("Learning store read timeout")
      ).toBeInTheDocument();

      mockDashboardFetch({
        healthRes: () =>
          jsonResponse({ detail: "SQLite connection pool exhausted" }, 503),
      });

      const { unmount } = render(<Dashboard userId="demo_user" interactionCount={0} />);
      expect(
        await screen.findByText("SQLite connection pool exhausted")
      ).toBeInTheDocument();
      unmount();
    });
  });

  describe("D. Interactive elements & E. Accessibility", () => {
    it("refreshes dashboard data, triggers onRefreshInteractions, and supports all navigation buttons including keyboard activation", async () => {
      const user = userEvent.setup();
      let memoryCount = 1;
      const onRefreshInteractions = vi.fn();
      const onNavigate = vi.fn();

      const fetchSpy = mockDashboardFetch({
        memoriesRes: () =>
          jsonResponse({
            user_id: "demo_user",
            count: memoryCount,
            memories: SAMPLE_MEMORIES.slice(0, memoryCount),
          }),
      });

      render(
        <Dashboard
          userId="demo_user"
          interactionCount={4}
          onRefreshInteractions={onRefreshInteractions}
          onNavigate={onNavigate}
        />
      );

      expect(
        await screen.findByText("Memories (demo_user): 1 | Refined: 1")
      ).toBeInTheDocument();

      // Verify section headings hierarchy
      expect(
        screen.getByRole("heading", { level: 2, name: /Agent Status:/i })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("heading", {
          level: 2,
          name: "Active Learned Behavioral Guidelines",
        })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { level: 2, name: "Quick Navigation" })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { level: 3, name: "Chat with Agent" })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("heading", {
          level: 2,
          name: "Recent Knowledge Activity",
        })
      ).toBeInTheDocument();

      // Trigger refresh and confirm updated data
      memoryCount = 2;
      const refreshBtn = screen.getByRole("button", {
        name: "Refresh Dashboard",
      });
      await user.click(refreshBtn);

      expect(onRefreshInteractions).toHaveBeenCalledTimes(1);
      await waitFor(() => {
        expect(
          screen.getByText("Memories (demo_user): 2 | Refined: 1")
        ).toBeInTheDocument();
      });
      expect(fetchSpy).toHaveBeenCalledTimes(6);

      // Quick navigation and guidelines shortcut buttons
      await user.click(
        screen.getByRole("button", { name: /Inspect Learning History/i })
      );
      expect(onNavigate).toHaveBeenCalledWith("learning");

      await user.click(
        screen.getByRole("button", { name: /Chat with Agent/i })
      );
      expect(onNavigate).toHaveBeenCalledWith("chat");

      await user.click(
        screen.getByRole("button", { name: /Memory Management/i })
      );
      expect(onNavigate).toHaveBeenCalledWith("memory");

      const evalBtn = screen.getByRole("button", {
        name: /Evaluation Benchmarks/i,
      });
      evalBtn.focus();
      expect(evalBtn).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(onNavigate).toHaveBeenLastCalledWith("evaluation");
    });
  });
});
