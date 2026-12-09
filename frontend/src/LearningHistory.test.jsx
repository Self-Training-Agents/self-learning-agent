import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LearningHistory from "./LearningHistory";

const SAMPLE_MEMORIES = [
  {
    id: 10,
    content: "User prefers Java for competitive programming.",
    type: "preference",
    scope: "competitive programming",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-02T10:00:00Z",
    last_used_at: "2026-12-03T12:00:00Z",
  },
];

const SAMPLE_PROPOSALS = [
  {
    proposal_id: "prop-accepted-1",
    timestamp: "2026-12-02T12:00:00Z",
    target_weakness: "Contest language mismatch",
    failure_category: "preference_conflict",
    proposed_rule: "Always check competitive programming preferences for contest queries.",
    rationale: "Improves contest preference adherence.",
    status: "accepted",
    rejection_reason: null,
    feedback_ids: ["fb-1"],
    validation_results: {
      baseline_score: 70,
      candidate_score: 85,
      improvement: 15,
      passed_cases: 9,
      total_cases: 10,
    },
  },
  {
    proposal_id: "prop-rejected-1",
    timestamp: "2026-12-02T13:00:00Z",
    target_weakness: "Overbroad rule",
    failure_category: "preference_conflict",
    proposed_rule: "Always use Java for all coding tasks.",
    rationale: "Too broad.",
    status: "rejected",
    rejection_reason: "Regression detected on Python scripting scenarios.",
    feedback_ids: ["fb-2"],
    validation_results: {
      baseline_score: 80,
      candidate_score: 60,
      improvement: -20,
      passed_cases: 6,
      total_cases: 10,
    },
  },
  {
    proposal_id: "prop-inconclusive-1",
    timestamp: "2026-12-02T14:00:00Z",
    target_weakness: "Marginal change",
    failure_category: "general_quality",
    proposed_rule: "Verify concise formatting when answering conceptual queries.",
    rationale: "Marginal delta.",
    status: "inconclusive",
    rejection_reason: "Improvement below threshold.",
    feedback_ids: ["fb-3"],
    validation_results: {
      baseline_score: 78,
      candidate_score: 79,
      improvement: 1,
      passed_cases: 8,
      total_cases: 10,
    },
  },
];

const SAMPLE_HISTORY = {
  statistics: {
    total_interactions: 12,
    total_feedback: 3,
    positive_feedback: 1,
    negative_feedback: 2,
    neutral_feedback: 0,
    total_proposals: 3,
    accepted_proposals: 1,
    rejected_proposals: 1,
    inconclusive_proposals: 1,
    acceptance_rate: 33.3,
    before_learning_avg_score: 76,
    after_learning_avg_score: 85,
    behavioral_consistency: 90,
    improvement_retention_rate: 100,
    repeated_mistake_frequency: { preference_conflict: 2 },
  },
  active_guidance: [
    "Always check competitive programming preferences for contest queries.",
  ],
  rejected_rules: ["Always use Java for all coding tasks."],
  proposals: SAMPLE_PROPOSALS,
};

const SAMPLE_GUIDANCE = {
  total: 2,
  active_count: 1,
  guidance: [
    {
      rule_id: 1,
      proposal_id: "prop-accepted-1",
      rule_text: "Always check competitive programming preferences for contest queries.",
      failure_category: "preference_conflict",
      is_active: true,
      created_at: "2026-12-02T12:00:00Z",
    },
    {
      rule_id: 2,
      proposal_id: "prop-accepted-2",
      rule_text: "Do not leak unrelated hobbies into factual explanations.",
      failure_category: "irrelevant_memory_leakage",
      is_active: false,
      created_at: "2026-12-03T12:00:00Z",
    },
  ],
};

const SAMPLE_FEEDBACK = {
  total: 1,
  stats: { total_feedback: 1 },
  feedback: [
    {
      feedback_id: "fb-1",
      rating: "negative",
      failure_category: "preference_conflict",
      user_id: "demo_user",
      query: "Solve a Codeforces problem",
      comment: "Prefer Java for competitive programming.",
      timestamp: "2026-12-02T11:30:00Z",
    },
  ],
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockInitialFetch({
  memoriesRes = () => jsonResponse({ user_id: "demo_user", count: 1, memories: SAMPLE_MEMORIES }),
  historyRes = () => jsonResponse(SAMPLE_HISTORY),
  guidanceRes = () => jsonResponse(SAMPLE_GUIDANCE),
  feedbackRes = () => jsonResponse(SAMPLE_FEEDBACK),
  onOther = null,
} = {}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
    const target = String(url);
    if (target.includes("/memories/")) return memoriesRes(target, options);
    if (target.endsWith("/learning/history")) return historyRes(target, options);
    if (target.includes("/learning/guidance") && (!options || !options.method || options.method === "GET")) {
      return guidanceRes(target, options);
    }
    if (target.includes("/feedback")) return feedbackRes(target, options);
    if (onOther) return onOther(target, options);
    throw new Error(`Unexpected fetch URL: ${target}`);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LearningHistory component", () => {
  it("shows loading indicators during pending requests and loads memory and learning history", async () => {
    let resolveMem;
    let resolveHist;
    let resolveGuid;
    let resolveFb;

    vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
      const target = String(url);
      if (target.includes("/memories/")) {
        return new Promise((r) => {
          resolveMem = r;
        });
      }
      if (target.endsWith("/learning/history")) {
        return new Promise((r) => {
          resolveHist = r;
        });
      }
      if (target.includes("/learning/guidance")) {
        return new Promise((r) => {
          resolveGuid = r;
        });
      }
      return new Promise((r) => {
        resolveFb = r;
      });
    });

    render(<LearningHistory userId="demo_user" />);

    expect(screen.getAllByText("...")).toHaveLength(4);

    resolveMem(jsonResponse({ user_id: "demo_user", count: 1, memories: SAMPLE_MEMORIES }));
    resolveHist(jsonResponse(SAMPLE_HISTORY));
    resolveGuid(jsonResponse(SAMPLE_GUIDANCE));
    resolveFb(jsonResponse(SAMPLE_FEEDBACK));

    expect(
      await screen.findByText("Knowledge Evolution Timeline")
    ).toBeInTheDocument();
    expect(
      screen.getAllByText("User prefers Java for competitive programming.").length
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByRole("button", { name: /Behavioral Self-Improvement \(3\)/i })
    ).toBeInTheDocument();
  });

  it("switches between Memory Learning and Behavioral Self-Improvement tabs and displays guidelines", async () => {
    const user = userEvent.setup();
    mockInitialFetch();

    render(<LearningHistory userId="demo_user" />);

    await screen.findByRole("button", { name: /Behavioral Self-Improvement \(3\)/i });

    const memoryTab = screen.getByRole("button", { name: /Memory Learning/i });
    const behavioralTab = screen.getByRole("button", {
      name: /Behavioral Self-Improvement/i,
    });
    expect(memoryTab).toHaveAttribute("aria-pressed", "true");
    expect(behavioralTab).toHaveAttribute("aria-pressed", "false");

    await user.click(behavioralTab);
    expect(behavioralTab).toHaveAttribute("aria-pressed", "true");
    expect(memoryTab).toHaveAttribute("aria-pressed", "false");

    expect(screen.getByText("Behavioral Guidelines Control")).toBeInTheDocument();
    expect(screen.getByText("1 active / 2 total")).toBeInTheDocument();
    expect(screen.getByText("Rule #1")).toBeInTheDocument();
    expect(screen.getByText("Rule #2")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Deactivate rule 1" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Activate rule 2" })
    ).toBeInTheDocument();
    expect(screen.getByText("90%")).toBeInTheDocument();

    await user.click(memoryTab);
    expect(memoryTab).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Knowledge Evolution Timeline")).toBeInTheDocument();
  });

  it("displays API errors cleanly without misleading 0% or 100% fallback metrics", async () => {
    const user = userEvent.setup();
    mockInitialFetch({
      memoriesRes: () => jsonResponse({ detail: "Memory store unavailable" }, 500),
      historyRes: () => jsonResponse({ detail: "History database error" }, 500),
      guidanceRes: () => jsonResponse({ detail: "Guidance query failed" }, 500),
      feedbackRes: () => jsonResponse({ detail: "Feedback store failed" }, 500),
    });

    render(<LearningHistory userId="demo_user" />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Memory store unavailable"
    );

    await user.click(
      screen.getByRole("button", { name: /Behavioral Self-Improvement/i })
    );

    expect(await screen.findByText("History database error")).toBeInTheDocument();
    expect(screen.getByText("Guidance query failed")).toBeInTheDocument();
    expect(screen.getByText("Feedback store failed")).toBeInTheDocument();
    expect(screen.queryByText("100%")).not.toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(8);
  });

  it("activates an inactive guideline via PATCH and updates the UI", async () => {
    const user = userEvent.setup();
    const fetchSpy = mockInitialFetch({
      onOther: async (target, options) => {
        if (target.endsWith("/learning/guidance/2") && options?.method === "PATCH") {
          return jsonResponse({
            success: true,
            rule: { ...SAMPLE_GUIDANCE.guidance[1], is_active: true },
            message: "Guidance rule 2 activated.",
          });
        }
        throw new Error(`Unexpected request: ${target}`);
      },
    });

    render(<LearningHistory userId="demo_user" />);

    await screen.findByRole("button", { name: /Behavioral Self-Improvement \(3\)/i });
    await user.click(
      screen.getByRole("button", { name: /Behavioral Self-Improvement/i })
    );

    const activateBtn = await screen.findByRole("button", {
      name: "Activate rule 2",
    });

    // Next GET /learning/guidance refresh after PATCH returns both active
    fetchSpy.mockImplementation(async (url, options) => {
      const target = String(url);
      if (target.endsWith("/learning/guidance/2") && options?.method === "PATCH") {
        return jsonResponse({
          success: true,
          rule: { ...SAMPLE_GUIDANCE.guidance[1], is_active: true },
          message: "Guidance rule 2 activated.",
        });
      }
      if (target.includes("/learning/guidance")) {
        return jsonResponse({
          total: 2,
          active_count: 2,
          guidance: [
            SAMPLE_GUIDANCE.guidance[0],
            { ...SAMPLE_GUIDANCE.guidance[1], is_active: true },
          ],
        });
      }
      if (target.endsWith("/learning/history")) return jsonResponse(SAMPLE_HISTORY);
      if (target.includes("/memories/")) {
        return jsonResponse({ user_id: "demo_user", count: 1, memories: SAMPLE_MEMORIES });
      }
      return jsonResponse(SAMPLE_FEEDBACK);
    });

    await user.click(activateBtn);

    expect(
      await screen.findByText("Guidance rule 2 activated.")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Deactivate rule 2" })
    ).toBeInTheDocument();
    expect(screen.getByText("2 active / 2 total")).toBeInTheDocument();

    const patchCall = fetchSpy.mock.calls.find(
      ([u, opts]) =>
        String(u).endsWith("/learning/guidance/2") && opts?.method === "PATCH"
    );
    expect(patchCall).toBeDefined();
    expect(JSON.parse(patchCall[1].body)).toEqual({ is_active: true });
  });

  it("deactivates an active guideline via PATCH and disables buttons while in progress", async () => {
    const user = userEvent.setup();
    let resolvePatch;
    const patchPromise = new Promise((resolve) => {
      resolvePatch = resolve;
    });

    const fetchSpy = mockInitialFetch({
      onOther: (target, options) => {
        if (target.endsWith("/learning/guidance/1") && options?.method === "PATCH") {
          return patchPromise;
        }
        throw new Error(`Unexpected request: ${target}`);
      },
    });

    render(<LearningHistory userId="demo_user" />);

    await screen.findByRole("button", { name: /Behavioral Self-Improvement \(3\)/i });
    await user.click(
      screen.getByRole("button", { name: /Behavioral Self-Improvement/i })
    );

    const deactivateBtn = await screen.findByRole("button", {
      name: "Deactivate rule 1",
    });
    const activateOtherBtn = screen.getByRole("button", {
      name: "Activate rule 2",
    });

    await user.click(deactivateBtn);

    expect(deactivateBtn).toBeDisabled();
    expect(activateOtherBtn).toBeDisabled();
    expect(deactivateBtn).toHaveTextContent("Updating...");

    // Update mock for post-PATCH refresh calls
    fetchSpy.mockImplementation(async (url) => {
      const target = String(url);
      if (target.includes("/learning/guidance")) {
        return jsonResponse({
          total: 2,
          active_count: 0,
          guidance: [
            { ...SAMPLE_GUIDANCE.guidance[0], is_active: false },
            SAMPLE_GUIDANCE.guidance[1],
          ],
        });
      }
      if (target.endsWith("/learning/history")) return jsonResponse(SAMPLE_HISTORY);
      if (target.includes("/memories/")) {
        return jsonResponse({ user_id: "demo_user", count: 1, memories: SAMPLE_MEMORIES });
      }
      return jsonResponse(SAMPLE_FEEDBACK);
    });

    resolvePatch(
      jsonResponse({
        success: true,
        rule: { ...SAMPLE_GUIDANCE.guidance[0], is_active: false },
        message: "Guidance rule 1 deactivated.",
      })
    );

    expect(
      await screen.findByText("Guidance rule 1 deactivated.")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Activate rule 1" })
    ).toBeEnabled();
    expect(screen.getByText("0 active / 2 total")).toBeInTheDocument();

    const patchCall = fetchSpy.mock.calls.find(
      ([u, opts]) =>
        String(u).endsWith("/learning/guidance/1") && opts?.method === "PATCH"
    );
    expect(patchCall).toBeDefined();
    expect(JSON.parse(patchCall[1].body)).toEqual({ is_active: false });
  });

  it("displays a readable error when a guideline update fails", async () => {
    const user = userEvent.setup();
    mockInitialFetch({
      onOther: async (target, options) => {
        if (target.endsWith("/learning/guidance/1") && options?.method === "PATCH") {
          return jsonResponse(
            { detail: "Invalid or missing authentication credentials." },
            401
          );
        }
        throw new Error(`Unexpected request: ${target}`);
      },
    });

    render(<LearningHistory userId="demo_user" />);

    await screen.findByRole("button", { name: /Behavioral Self-Improvement \(3\)/i });
    await user.click(
      screen.getByRole("button", { name: /Behavioral Self-Improvement/i })
    );

    await user.click(
      await screen.findByRole("button", { name: "Deactivate rule 1" })
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Invalid or missing authentication credentials."
    );
    expect(
      screen.getByRole("button", { name: "Deactivate rule 1" })
    ).toBeEnabled();
  });

  it("runs self-learning optimization, shows loading state, and handles errors without crashing", async () => {
    const user = userEvent.setup();
    let resolveOpt;
    const optPromise = new Promise((resolve) => {
      resolveOpt = resolve;
    });

    const fetchSpy = mockInitialFetch({
      onOther: (target, options) => {
        if (target.endsWith("/learning/optimize") && options?.method === "POST") {
          return optPromise;
        }
        throw new Error(`Unexpected request: ${target}`);
      },
    });

    render(<LearningHistory userId="demo_user" />);

    await screen.findByRole("button", { name: /Behavioral Self-Improvement \(3\)/i });
    await user.click(
      screen.getByRole("button", { name: /Behavioral Self-Improvement/i })
    );

    const optBtn = await screen.findByRole("button", {
      name: "Run Self-Learning Optimization",
    });
    await user.click(optBtn);

    expect(optBtn).toBeDisabled();
    expect(optBtn).toHaveTextContent("Optimizing...");

    resolveOpt(
      jsonResponse({
        success: true,
        proposal: SAMPLE_PROPOSALS[0],
        message: "Improvement proposal generated and marked 'accepted'.",
      })
    );

    expect(
      await screen.findByText(
        "Improvement proposal generated and marked 'accepted'."
      )
    ).toBeInTheDocument();

    const optCall = fetchSpy.mock.calls.find(
      ([u, opts]) =>
        String(u).endsWith("/learning/optimize") && opts?.method === "POST"
    );
    expect(optCall).toBeDefined();
    expect(JSON.parse(optCall[1].body)).toEqual({ limit: 10 });

    // Trigger a failing optimization (non-JSON 502) and confirm graceful recovery
    fetchSpy.mockImplementation(async (url, options) => {
      const target = String(url);
      if (target.endsWith("/learning/optimize") && options?.method === "POST") {
        return new Response("<html>Bad Gateway</html>", { status: 502 });
      }
      if (target.includes("/memories/")) {
        return jsonResponse({ user_id: "demo_user", count: 1, memories: SAMPLE_MEMORIES });
      }
      if (target.endsWith("/learning/history")) return jsonResponse(SAMPLE_HISTORY);
      if (target.includes("/learning/guidance")) return jsonResponse(SAMPLE_GUIDANCE);
      return jsonResponse(SAMPLE_FEEDBACK);
    });

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Run Self-Learning Optimization" })
      ).toBeEnabled();
    });

    await user.click(
      screen.getByRole("button", { name: "Run Self-Learning Optimization" })
    );

    expect(
      await screen.findByText(/Optimization failed with status 502/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Run Self-Learning Optimization" })
    ).toBeEnabled();
  });

  it("filters improvement proposals by status", async () => {
    const user = userEvent.setup();
    mockInitialFetch();

    render(<LearningHistory userId="demo_user" />);

    await screen.findByRole("button", { name: /Behavioral Self-Improvement \(3\)/i });
    await user.click(
      screen.getByRole("button", { name: /Behavioral Self-Improvement/i })
    );

    await screen.findByText("Improvement Proposals Audit Log");
    expect(screen.getByText("Always use Java for all coding tasks.")).toBeInTheDocument();
    expect(
      screen.getByText("Verify concise formatting when answering conceptual queries.")
    ).toBeInTheDocument();

    const acceptedBtn = screen.getByRole("button", { name: "Accepted (1)" });
    await user.click(acceptedBtn);
    expect(acceptedBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "All (3)" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    expect(
      screen.queryByText("Always use Java for all coding tasks.")
    ).not.toBeInTheDocument();
    expect(screen.getByText("Contest language mismatch")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Rejected (1)" }));
    expect(screen.getByText("Always use Java for all coding tasks.")).toBeInTheDocument();
    expect(screen.queryByText("Contest language mismatch")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Inconclusive (1)" }));
    expect(
      screen.getByText("Verify concise formatting when answering conceptual queries.")
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Always use Java for all coding tasks.")
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All (3)" }));
    expect(screen.getByText("Always use Java for all coding tasks.")).toBeInTheDocument();
    expect(screen.getByText("Contest language mismatch")).toBeInTheDocument();
  });

  it("loads more than 50 feedback entries via offset pagination, deduplicates overlaps, and handles Load More errors", async () => {
    const user = userEvent.setup();
    const makeFb = (idx) => ({
      feedback_id: `fb-page-${idx}`,
      rating: idx % 2 === 0 ? "positive" : "negative",
      failure_category: idx % 2 === 0 ? null : "preference_conflict",
      user_id: "demo_user",
      query: `Feedback query #${idx}`,
      comment: `Comment #${idx}`,
      timestamp: "2026-12-02T11:30:00Z",
    });

    const page1 = Array.from({ length: 50 }, (_, i) => makeFb(i + 1));
    const page2WithOverlap = [
      makeFb(50), // overlapping duplicate should be deduplicated
      ...Array.from({ length: 15 }, (_, i) => makeFb(i + 51)),
    ];

    let page2Attempt = 0;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url) => {
        const target = String(url);
        if (target.includes("/memories/")) {
          return jsonResponse({ user_id: "demo_user", count: 1, memories: SAMPLE_MEMORIES });
        }
        if (target.endsWith("/learning/history")) return jsonResponse(SAMPLE_HISTORY);
        if (target.includes("/learning/guidance")) return jsonResponse(SAMPLE_GUIDANCE);
        if (target.includes("/feedback?limit=50&offset=0")) {
          return jsonResponse({ total: 65, stats: { total_feedback: 65 }, feedback: page1 });
        }
        if (target.includes("/feedback?limit=50&offset=50")) {
          page2Attempt += 1;
          if (page2Attempt === 1) {
            return jsonResponse({ detail: "Temporary feedback read failure" }, 503);
          }
          return jsonResponse({
            total: 65,
            stats: { total_feedback: 65 },
            feedback: page2WithOverlap,
          });
        }
        throw new Error(`Unexpected URL: ${target}`);
      });

    render(<LearningHistory userId="demo_user" />);

    await screen.findByRole("button", { name: /Behavioral Self-Improvement \(3\)/i });
    await user.click(
      screen.getByRole("button", { name: /Behavioral Self-Improvement/i })
    );

    expect(
      await screen.findByText(/Showing 50 of 65 total entries/i)
    ).toBeInTheDocument();
    expect(screen.getByText("Feedback query #1")).toBeInTheDocument();
    expect(screen.getByText("Feedback query #50")).toBeInTheDocument();
    expect(screen.queryByText("Feedback query #65")).not.toBeInTheDocument();

    // First Load More click fails cleanly without dropping first 50 entries
    await user.click(screen.getByRole("button", { name: "Load More Feedback" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Temporary feedback read failure"
    );
    expect(screen.getByText("Feedback query #1")).toBeInTheDocument();

    // Second Load More click succeeds, deduplicates overlap fb-page-50, and appends 51..65
    await user.click(screen.getByRole("button", { name: "Load More Feedback" }));

    await waitFor(() => {
      expect(screen.getByText("Feedback query #65")).toBeInTheDocument();
    });
    expect(screen.getAllByText("Feedback query #50")).toHaveLength(1);
    expect(
      screen.getByText(/Showing 65 of 65 total entries/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Load More Feedback" })
    ).not.toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\/feedback\?limit=50&offset=50$/),
      expect.objectContaining({ headers: expect.any(Object) })
    );
  });

  it("distinguishes fetched feedback count from missing total and handles empty feedback state", async () => {
    const user = userEvent.setup();
    const page1NoTotal = Array.from({ length: 50 }, (_, i) => ({
      feedback_id: `fb-nototal-${i + 1}`,
      rating: "positive",
      user_id: "demo_user",
      query: `No-total query #${i + 1}`,
      timestamp: "2026-12-02T11:30:00Z",
    }));

    mockInitialFetch({
      feedbackRes: () => jsonResponse({ feedback: page1NoTotal }),
    });

    const { unmount } = render(<LearningHistory userId="demo_user" />);
    await screen.findByRole("button", { name: /Behavioral Self-Improvement/i });
    await user.click(
      screen.getByRole("button", { name: /Behavioral Self-Improvement/i })
    );

    expect(
      await screen.findByText(/Showing 50 fetched entries \(total count unavailable\)/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Load More Feedback" })
    ).toBeInTheDocument();

    unmount();

    mockInitialFetch({
      feedbackRes: () => jsonResponse({ total: 0, stats: { total_feedback: 0 }, feedback: [] }),
    });

    render(<LearningHistory userId="demo_user" />);
    await screen.findByRole("button", { name: /Behavioral Self-Improvement/i });
    await user.click(
      screen.getByRole("button", { name: /Behavioral Self-Improvement/i })
    );

    expect(
      await screen.findByText(/No user feedback entries recorded yet/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Load More Feedback" })
    ).not.toBeInTheDocument();
  });
});
