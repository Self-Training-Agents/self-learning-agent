import { expect, test } from "@playwright/test";

const DEFAULT_MEMORIES = [
  {
    id: 1,
    content: "User prefers Java for competitive programming.",
    type: "preference",
    scope: "competitive programming",
    source: "I use Java on Codeforces.",
    importance: 0.9,
    confidence: 0.95,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-02T11:00:00Z",
    last_used_at: "2026-12-03T12:00:00Z",
  },
  {
    id: 2,
    content: "User is learning Rust for systems engineering.",
    type: "goal",
    scope: "systems",
    source: "Want to build a CLI in Rust.",
    importance: 0.8,
    confidence: 0.85,
    created_at: "2026-12-01T09:00:00Z",
    updated_at: "2026-12-01T09:00:00Z",
    last_used_at: null,
  },
  {
    id: 3,
    content: "User enjoys playing weekend cricket.",
    type: "interest",
    scope: "hobbies",
    importance: 0.6,
    confidence: 0.7,
    created_at: "2026-11-25T08:00:00Z",
    updated_at: "2026-11-25T08:00:00Z",
    last_used_at: null,
  },
];

const DEFAULT_PROPOSALS = [
  {
    proposal_id: "prop-e2e-1",
    timestamp: "2026-12-02T12:00:00Z",
    target_weakness: "Contest language mismatch",
    failure_category: "preference_conflict",
    proposed_rule:
      "Always check competitive programming preferences for contest queries.",
    rationale: "Improves contest adherence.",
    status: "accepted",
    rejection_reason: null,
    feedback_ids: ["fb-e2e-1"],
    validation_results: {
      baseline_score: 72,
      candidate_score: 88,
      improvement: 16,
      passed_cases: 9,
      total_cases: 10,
      regressions: [],
    },
  },
];

const DEFAULT_HISTORY = {
  statistics: {
    total_interactions: 18,
    total_feedback: 3,
    positive_feedback: 7,
    negative_feedback: 2,
    neutral_feedback: 0,
    total_proposals: 4,
    accepted_proposals: 2,
    rejected_proposals: 2,
    inconclusive_proposals: 0,
    active_rules_count: 1,
    acceptance_rate: 50,
    before_learning_avg_score: 72,
    after_learning_avg_score: 88,
    behavioral_consistency: 95,
    improvement_retention_rate: 100,
    repeated_mistake_frequency: { preference_conflict: 2 },
  },
  active_guidance: [
    "Always check competitive programming preferences for contest queries.",
  ],
  rejected_rules: [],
  proposals: DEFAULT_PROPOSALS,
};

const DEFAULT_GUIDANCE = {
  total: 2,
  active_count: 1,
  guidance: [
    {
      rule_id: 1,
      proposal_id: "prop-e2e-1",
      rule_text:
        "Always check competitive programming preferences for contest queries.",
      failure_category: "preference_conflict",
      is_active: true,
      created_at: "2026-12-02T12:00:00Z",
    },
    {
      rule_id: 2,
      proposal_id: "prop-e2e-2",
      rule_text: "Do not mention unrelated personal hobbies in factual answers.",
      failure_category: "irrelevant_memory_leakage",
      is_active: false,
      created_at: "2026-12-03T12:00:00Z",
    },
  ],
};

const DEFAULT_FEEDBACK = {
  total: 1,
  stats: { total_feedback: 1 },
  feedback: [
    {
      feedback_id: "fb-e2e-1",
      rating: "negative",
      failure_category: "preference_conflict",
      user_id: "demo_user",
      query: "Solve a Codeforces problem",
      comment: "Prefer Java for competitive programming.",
      timestamp: "2026-12-02T11:30:00Z",
    },
  ],
};

const DEFAULT_RETRIEVAL = {
  metrics: {
    baseline_success_rate: 53.33,
    contextual_success_rate: 100.0,
    baseline_ir: {
      k: 3,
      precision_at_k: 0.412,
      recall_at_k: 0.533,
      mrr: 0.556,
      hit_rate: 0.533,
    },
    contextual_ir: {
      k: 3,
      precision_at_k: 0.933,
      recall_at_k: 1.0,
      mrr: 1.0,
      hit_rate: 1.0,
    },
  },
  results: [],
};

function fulfillJson(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

/**
 * Intercepts all requests to the backend API so neither real DB writes nor
 * live Gemini calls can ever escape to 127.0.0.1:8000 during interaction tests.
 */
async function setupApiSandbox(page, customHandler = null) {
  const unmockedMutations = [];
  const pageErrors = [];
  const consoleErrors = [];

  page.on("pageerror", (err) => {
    pageErrors.push(err.message || String(err));
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });

  await page.route("http://127.0.0.1:8000/**", async (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const pathname = url.pathname;

    if (customHandler) {
      const handled = await customHandler({ route, request, method, url, pathname });
      if (handled) return;
    }

    // Fail-closed guard for any unmocked mutating request
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      unmockedMutations.push(`${method} ${pathname}`);
      await route.abort("failed");
      return;
    }

    // Deterministic read-only GET defaults
    if (pathname === "/health") {
      return fulfillJson(route, {
        status: "healthy",
        database: "connected",
        gemini_configured: false,
      });
    }
    if (pathname.startsWith("/memories/")) {
      return fulfillJson(route, {
        user_id: "demo_user",
        count: DEFAULT_MEMORIES.length,
        memories: DEFAULT_MEMORIES,
      });
    }
    if (pathname === "/learning/history") {
      return fulfillJson(route, DEFAULT_HISTORY);
    }
    if (pathname === "/learning/guidance") {
      return fulfillJson(route, DEFAULT_GUIDANCE);
    }
    if (pathname === "/feedback") {
      return fulfillJson(route, DEFAULT_FEEDBACK);
    }
    if (pathname.startsWith("/sessions/")) {
      return fulfillJson(route, {
        user_id: "demo_user",
        session_id: "mock_session",
        count: 0,
        messages: [],
      });
    }
    if (pathname === "/evaluation/retrieval") {
      return fulfillJson(route, DEFAULT_RETRIEVAL);
    }
    if (pathname === "/documents") {
      return fulfillJson(route, { count: 0, documents: [] });
    }

    unmockedMutations.push(`UNHANDLED ${method} ${pathname}`);
    return route.abort("failed");
  });

  return {
    assertNoErrors({ allowConsoleErrors = false } = {}) {
      expect(unmockedMutations).toEqual([]);
      expect(pageErrors).toEqual([]);
      if (!allowConsoleErrors) {
        expect(consoleErrors).toEqual([]);
      }
    },
  };
}

test.describe("Mocked browser interaction workflows", () => {
  test("Chat: sends messages with loading state, renders errors, submits feedback, and handles Clear Chat modal", async ({
    page,
  }) => {
    let chatTurn = 0;
    const recordedRequests = [];

    const sandbox = await setupApiSandbox(page, async ({ route, request, method, pathname }) => {
      if (pathname === "/chat" && method === "POST") {
        chatTurn += 1;
        const body = request.postDataJSON();
        recordedRequests.push({ endpoint: "/chat", body });

        if (chatTurn === 1) {
          await new Promise((r) => setTimeout(r, 150));
          await fulfillJson(route, {
            interaction_id: "e2e-int-1",
            response: "WAL writes changes to an append-only log before checkpointing.",
            memories_used: ["User builds APIs with FastAPI."],
            rag_chunks_used: [],
            applied_guidance: [
              "Always check competitive programming preferences for contest queries.",
            ],
            memory_extracted: null,
          });
          return true;
        }
        await fulfillJson(
          route,
          { detail: "Gemini API is not configured." },
          503
        );
        return true;
      }

      if (pathname === "/feedback" && method === "POST") {
        recordedRequests.push({
          endpoint: "/feedback",
          body: request.postDataJSON(),
        });
        await fulfillJson(route, {
          success: true,
          feedback_id: "e2e-fb-1",
          interaction_id: "e2e-int-1",
          message: "Feedback recorded.",
        });
        return true;
      }

      return false;
    });

    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await nav.getByRole("button", { name: "Chat" }).click();

    await expect(
      page.getByText("Start a conversation with your agent...")
    ).toBeVisible();

    const input = page.getByLabel("Chat message input");
    const sendBtn = page.getByRole("button", { name: "Send message" });

    // Send first message and verify loading indicator
    await input.fill("Explain SQLite WAL mode");
    await sendBtn.click();

    await expect(page.getByText("Explain SQLite WAL mode")).toBeVisible();
    await expect(page.getByText("Agent is thinking...")).toBeVisible();
    await expect(sendBtn).toBeDisabled();

    await expect(
      page.getByText(
        "WAL writes changes to an append-only log before checkpointing."
      )
    ).toBeVisible();
    await expect(page.getByText("1 memory retrieved")).toBeVisible();

    // Feedback selection, toggle, and submission
    const upBtn = page.getByRole("button", { name: "Mark response as helpful" });
    const downBtn = page.getByRole("button", {
      name: "Mark response as not helpful",
    });

    await upBtn.click();
    await expect(upBtn).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Positive feedback selected")).toBeVisible();

    await downBtn.click();
    await expect(downBtn).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.getByText(/Negative feedback selected/i)
    ).toBeVisible();

    await page
      .getByLabel("Optional feedback comment")
      .fill("Include a short code snippet.");
    await page.getByRole("button", { name: "Submit Feedback" }).click();

    await expect(page.getByText("Improvement feedback saved")).toBeVisible();

    // Clear Chat modal: Cancel preserves messages, Confirm clears and rotates sessionId
    const initialSessionId = await page.evaluate(() =>
      localStorage.getItem("agent_active_session_id_demo_user")
    );

    const clearTrigger = page.getByRole("button", {
      name: "Clear chat conversation",
    });
    await clearTrigger.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Explain SQLite WAL mode")).toBeVisible();

    await clearTrigger.click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Clear Chat" })
      .click();
    await expect(
      page.getByText("Start a conversation with your agent...")
    ).toBeVisible();

    const rotatedSessionId = await page.evaluate(() =>
      localStorage.getItem("agent_active_session_id_demo_user")
    );
    expect(rotatedSessionId).toBeTruthy();
    expect(rotatedSessionId).not.toBe(initialSessionId);

    // Second message triggers mocked 503 error response
    await input.fill("Trigger backend error");
    await sendBtn.click();
    await expect(
      page.getByText("Gemini API is not configured.")
    ).toBeVisible();

    expect(recordedRequests.some((r) => r.endpoint === "/chat")).toBe(true);
    expect(recordedRequests.some((r) => r.endpoint === "/feedback")).toBe(true);

    sandbox.assertNoErrors({ allowConsoleErrors: true });
  });

  test("Memory: loads records, searches, filters by category, refreshes, and handles failed & successful deletions", async ({
    page,
  }) => {
    let memories = [...DEFAULT_MEMORIES];
    let memoryGets = 0;
    let deleteAttempts = 0;

    const sandbox = await setupApiSandbox(page, async ({ route, method, pathname }) => {
      if (pathname === "/memories/demo_user" && method === "GET") {
        memoryGets += 1;
        await fulfillJson(route, {
          user_id: "demo_user",
          count: memories.length,
          memories,
        });
        return true;
      }

      if (pathname === "/memories/demo_user/1" && method === "DELETE") {
        deleteAttempts += 1;
        if (deleteAttempts === 1) {
          await fulfillJson(
            route,
            { detail: [{ msg: "Simulated delete failure" }] },
            422
          );
          return true;
        }
        memories = memories.filter((m) => m.id !== 1);
        await fulfillJson(route, {
          success: true,
          user_id: "demo_user",
          deleted_id: 1,
        });
        return true;
      }

      return false;
    });

    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await nav.getByRole("button", { name: "Memory" }).click();

    await expect(
      page.getByText("User prefers Java for competitive programming.")
    ).toBeVisible();
    await expect(page.getByText("Showing 3 of 3")).toBeVisible();

    // Search filter
    const searchInput = page.getByLabel("Search memories");
    await searchInput.fill("Rust");
    await expect(page.getByText("Showing 1 of 3")).toBeVisible();
    await expect(
      page.getByText("User is learning Rust for systems engineering.")
    ).toBeVisible();
    await page.getByRole("button", { name: "Clear search query" }).click();
    await expect(page.getByText("Showing 3 of 3")).toBeVisible();

    // Category filter
    await page.getByRole("button", { name: "Preference" }).click();
    await expect(page.getByText("Showing 1 of 3")).toBeVisible();
    await page.getByRole("button", { name: "All" }).click();
    await expect(page.getByText("Showing 3 of 3")).toBeVisible();

    // Refresh
    const getsBeforeRefresh = memoryGets;
    await page.getByRole("button", { name: "Refresh memories" }).click();
    await expect.poll(() => memoryGets).toBeGreaterThan(getsBeforeRefresh);

    // Failed delete keeps remaining cards visible
    const javaCardText = page.getByText(
      "User prefers Java for competitive programming."
    );
    const deleteBtns = page.getByRole("button", { name: "Delete memory" });
    await deleteBtns.first().click();

    await expect(page.getByRole("alert")).toContainText(
      "Simulated delete failure"
    );
    await expect(javaCardText).toBeVisible();
    await expect(
      page.getByText("User is learning Rust for systems engineering.")
    ).toBeVisible();

    await page
      .getByRole("button", { name: "Dismiss connection error" })
      .click();

    // Successful mocked deletion removes card from list
    await page.getByRole("button", { name: "Delete memory" }).first().click();
    await expect(javaCardText).toBeHidden();
    await expect(page.getByText("Showing 2 of 2")).toBeVisible();

    sandbox.assertNoErrors({ allowConsoleErrors: true });
  });

  test("Learning History: switches tabs, toggles guidelines via mocked PATCH, runs optimization, and shows errors", async ({
    page,
  }) => {
    let guidanceList = DEFAULT_GUIDANCE.guidance.map((g) => ({ ...g }));
    let patchFailMode = false;

    const sandbox = await setupApiSandbox(page, async ({ route, request, method, pathname }) => {
      if (pathname === "/learning/guidance" && method === "GET") {
        const activeCount = guidanceList.filter((g) => g.is_active).length;
        await fulfillJson(route, {
          total: guidanceList.length,
          active_count: activeCount,
          guidance: guidanceList,
        });
        return true;
      }

      if (pathname.startsWith("/learning/guidance/") && method === "PATCH") {
        if (patchFailMode) {
          await fulfillJson(
            route,
            { detail: "Invalid or missing authentication credentials." },
            401
          );
          return true;
        }
        const ruleId = Number(pathname.split("/").pop());
        const { is_active } = request.postDataJSON();
        guidanceList = guidanceList.map((g) =>
          g.rule_id === ruleId ? { ...g, is_active } : g
        );
        const updated = guidanceList.find((g) => g.rule_id === ruleId);
        await fulfillJson(route, {
          success: true,
          rule: updated,
          message: `Guidance rule ${ruleId} ${is_active ? "activated" : "deactivated"}.`,
        });
        return true;
      }

      if (pathname === "/learning/optimize" && method === "POST") {
        await new Promise((r) => setTimeout(r, 120));
        await fulfillJson(route, {
          success: true,
          proposal: DEFAULT_PROPOSALS[0],
          message: "Improvement proposal generated and marked 'accepted'.",
        });
        return true;
      }

      return false;
    });

    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await nav.getByRole("button", { name: "Learning History" }).click();

    await expect(
      page.getByRole("heading", { level: 2, name: "Knowledge Evolution Timeline" })
    ).toBeVisible();

    await page
      .getByRole("button", { name: /Behavioral Self-Improvement/i })
      .click();
    await expect(page.getByText("1 active / 2 total")).toBeVisible();

    // Deactivate rule 1
    await page.getByRole("button", { name: "Deactivate rule 1" }).click();
    await expect(page.getByText("Guidance rule 1 deactivated.")).toBeVisible();
    await expect(page.getByText("0 active / 2 total")).toBeVisible();

    // Activate rule 2
    await page.getByRole("button", { name: "Activate rule 2" }).click();
    await expect(page.getByText("Guidance rule 2 activated.")).toBeVisible();
    await expect(page.getByText("1 active / 2 total")).toBeVisible();

    // Run mocked optimization
    const optBtn = page.getByRole("button", {
      name: "Run Self-Learning Optimization",
    });
    await optBtn.click();
    await expect(
      page.getByText("Improvement proposal generated and marked 'accepted'.")
    ).toBeVisible();

    // Trigger mocked 401 PATCH error
    patchFailMode = true;
    await page.getByRole("button", { name: "Deactivate rule 2" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "Invalid or missing authentication credentials."
    );

    sandbox.assertNoErrors({ allowConsoleErrors: true });
  });

  test("Evaluation: renders diagnostics, filters/expands scenarios, runs mocked held-out evaluation with accurate regression percentage, and handles errors", async ({
    page,
  }) => {
    let heldOutAttempts = 0;

    const sandbox = await setupApiSandbox(page, async ({ route, request, method, pathname }) => {
      if (pathname === "/evaluation/held-out" && method === "POST") {
        heldOutAttempts += 1;
        if (heldOutAttempts === 1) {
          expect(request.postDataJSON()).toEqual({ use_llm_judge: false });
          await fulfillJson(route, {
            total_cases: 60,
            mode: "deterministic_rubric",
            active_guidance_count: 1,
            regression_rate: 5.0,
            baseline_score: 75.4,
            after_learning_score: 89.2,
            improvement: 13.8,
            criteria_comparison: [
              {
                metric: "query_relevance",
                baseline: 78.0,
                after_learning: 92.5,
                difference: 14.5,
              },
            ],
          });
          return true;
        }
        await fulfillJson(
          route,
          { detail: "Held-out runner temporarily unavailable" },
          503
        );
        return true;
      }

      return false;
    });

    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await nav.getByRole("button", { name: "Evaluation" }).click();

    await expect(page.getByText("Connected (Online)")).toBeVisible();
    await expect(page.getByText("0.933")).toBeVisible();

    // Scenario Explorer filter, search, and expand
    await page.getByRole("button", { name: "Baseline Failed (7)" }).click();
    await expect(page.getByText("memory_scope_01")).toBeHidden();
    await expect(page.getByText("memory_scope_02")).toBeVisible();

    await page.getByLabel("Search benchmark scenarios").fill("Codeforces");
    await expect(page.getByText("memory_retrieval_01")).toBeVisible();
    await page.getByRole("button", { name: "Clear scenario search" }).click();
    await page.getByRole("button", { name: /All \(15\)/i }).click();

    const scenarioBtn = page.getByRole("button", { name: /memory_scope_01/i });
    await expect(scenarioBtn).toHaveAttribute("aria-expanded", "false");
    await scenarioBtn.click();
    await expect(scenarioBtn).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("User Test Query:")).toBeVisible();

    // Held-out evaluation with regression_rate: 5.0 -> 5.0%
    const heldOutBtn = page.getByRole("button", {
      name: "Run Held-Out Suite (60)",
    });
    await heldOutBtn.click();

    await expect(
      page.getByText("Live Held-Out Suite Results (60 Scenarios)")
    ).toBeVisible();
    await expect(page.getByText("5.0%")).toBeVisible();
    await expect(page.getByText("500.0%")).toBeHidden();

    // Held-out error response display
    await heldOutBtn.click();
    await expect(
      page.getByText("Held-out runner temporarily unavailable")
    ).toBeVisible();

    sandbox.assertNoErrors({ allowConsoleErrors: true });
  });

  test("Dashboard: displays mocked statistics, refreshes updated metrics, and navigates via Quick Navigation", async ({
    page,
  }) => {
    let interactionsCount = 18;

    const sandbox = await setupApiSandbox(page, async ({ route, method, pathname }) => {
      if (pathname === "/learning/history" && method === "GET") {
        await fulfillJson(route, {
          ...DEFAULT_HISTORY,
          statistics: {
            ...DEFAULT_HISTORY.statistics,
            total_interactions: interactionsCount,
          },
        });
        return true;
      }
      return false;
    });

    await page.goto("/");

    await expect(page.getByText("Online & Operational")).toBeVisible();
    await expect(page.getByText("18")).toBeVisible();
    await expect(page.getByText("+7")).toBeVisible();
    await expect(page.getByText("-2")).toBeVisible();
    await expect(page.getByText("Accepted: 2 | Rejected: 2")).toBeVisible();

    // Refresh Dashboard with updated mocked data
    interactionsCount = 21;
    await page.getByRole("button", { name: "Refresh Dashboard" }).click();
    await expect(page.getByText("21")).toBeVisible();

    // Quick Navigation links
    const nav = page.getByRole("navigation", { name: "Primary navigation" });

    await page.getByRole("button", { name: /Chat with Agent/i }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Chat with Agent" })
    ).toBeVisible();

    await nav.getByRole("button", { name: "Dashboard" }).click();
    await page.getByRole("button", { name: /Memory Management/i }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Agent Memory" })
    ).toBeVisible();

    await nav.getByRole("button", { name: "Dashboard" }).click();
    await page.getByRole("button", { name: /View Timeline/i }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Learning History" })
    ).toBeVisible();

    await nav.getByRole("button", { name: "Dashboard" }).click();
    await page.getByRole("button", { name: /Evaluation Benchmarks/i }).click();
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: /Agent Evaluation & Benchmarks/i,
      })
    ).toBeVisible();

    sandbox.assertNoErrors();
  });
});
