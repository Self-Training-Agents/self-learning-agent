import { expect, test } from "@playwright/test";

const MOCK_MEMORIES = [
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
];

const MOCK_HISTORY = {
  statistics: {
    total_interactions: 10,
    total_feedback: 2,
    positive_feedback: 2,
    negative_feedback: 0,
    neutral_feedback: 0,
    total_proposals: 1,
    accepted_proposals: 1,
    rejected_proposals: 0,
    inconclusive_proposals: 0,
    active_rules_count: 1,
    acceptance_rate: 100,
    before_learning_avg_score: 75,
    after_learning_avg_score: 90,
    behavioral_consistency: 95,
    improvement_retention_rate: 100,
    repeated_mistake_frequency: {},
  },
  active_guidance: ["Check competitive programming preferences."],
  rejected_rules: [],
  proposals: [],
};

const MOCK_RETRIEVAL = {
  metrics: {
    baseline_success_rate: 53.33,
    contextual_success_rate: 100.0,
    baseline_ir: { k: 3, precision_at_k: 0.4, recall_at_k: 0.5, mrr: 0.5, hit_rate: 0.5 },
    contextual_ir: { k: 3, precision_at_k: 0.9, recall_at_k: 1.0, mrr: 1.0, hit_rate: 1.0 },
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

async function setupRoutingSandbox(page) {
  const unmockedMutations = [];
  const pageErrors = [];
  const consoleErrors = [];

  page.on("pageerror", (err) => pageErrors.push(err.message || String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  await page.route("http://127.0.0.1:8000/**", async (route) => {
    const request = route.request();
    const method = request.method();
    const pathname = new URL(request.url()).pathname;

    if (method === "GET" && pathname === "/health") {
      await fulfillJson(route, { status: "healthy", database: "connected" });
      return;
    }
    if (method === "GET" && pathname.startsWith("/memories/")) {
      await fulfillJson(route, {
        user_id: "demo_user",
        count: MOCK_MEMORIES.length,
        memories: MOCK_MEMORIES,
      });
      return;
    }
    if (method === "GET" && pathname === "/learning/history") {
      await fulfillJson(route, MOCK_HISTORY);
      return;
    }
    if (method === "GET" && pathname === "/learning/guidance") {
      await fulfillJson(route, { total: 0, active_count: 0, guidance: [] });
      return;
    }
    if (method === "GET" && pathname === "/feedback") {
      await fulfillJson(route, { total: 0, stats: { total_feedback: 0 }, feedback: [] });
      return;
    }
    if (method === "GET" && pathname === "/evaluation/retrieval") {
      await fulfillJson(route, MOCK_RETRIEVAL);
      return;
    }
    if (method === "GET" && pathname === "/documents") {
      await fulfillJson(route, { count: 0, documents: [] });
      return;
    }
    if (method === "GET" && pathname.startsWith("/sessions/")) {
      await fulfillJson(route, { user_id: "demo_user", session_id: "s1", count: 0, messages: [] });
      return;
    }
    if (method === "POST" && pathname === "/chat") {
      await fulfillJson(route, {
        response: "Mocked reply across route navigation.",
        interaction_id: "int-route-1",
        memories_used: [],
        rag_chunks_used: [],
        applied_guidance: [],
        memory_extracted: null,
      });
      return;
    }

    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      unmockedMutations.push(`${method} ${pathname}`);
      await route.abort();
      return;
    }

    await fulfillJson(route, { detail: `Unhandled ${method} ${pathname}` }, 404);
  });

  return {
    assertCleanRun: () => {
      expect(unmockedMutations).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    },
  };
}

test.describe("URL-synchronized navigation and browser history", () => {
  test("root / redirects to /dashboard, sidebar navigation updates URLs without reload, and Back/Forward/Refresh preserve state", async ({
    page,
  }) => {
    const sandbox = await setupRoutingSandbox(page);
    await page.setViewportSize({ width: 1366, height: 768 });

    await page.goto("/");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Agent Dashboard" })
    ).toBeVisible();

    // Sentinel attached to window to verify SPA navigation does not full-reload the page
    await page.evaluate(() => {
      window.__spaSentinel = "alive";
    });

    const nav = page.getByRole("navigation", { name: "Primary navigation" });

    // Navigate Dashboard -> Chat and verify in-progress Chat state survives switching routes
    await nav.getByRole("button", { name: "Chat" }).click();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(nav.getByRole("button", { name: "Chat" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    const chatInput = page.getByLabel("Chat message input");
    await chatInput.fill("Keep this message during routing");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(
      page.getByText("Mocked reply across route navigation.")
    ).toBeVisible();

    // Navigate Chat -> Memory -> Learning History -> Evaluation
    await nav.getByRole("button", { name: "Memory" }).click();
    await expect(page).toHaveURL(/\/memory$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Agent Memory" })
    ).toBeVisible();

    await nav.getByRole("button", { name: "Learning History" }).click();
    await expect(page).toHaveURL(/\/learning-history$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Learning History" })
    ).toBeVisible();

    await nav.getByRole("button", { name: "Evaluation" }).click();
    await expect(page).toHaveURL(/\/evaluation$/);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: /Agent Evaluation & Benchmarks/i,
      })
    ).toBeVisible();

    // Verify no full page reload occurred during sidebar navigation
    const sentinelBeforeHistory = await page.evaluate(() => window.__spaSentinel);
    expect(sentinelBeforeHistory).toBe("alive");

    // Refresh preserves /evaluation
    await page.reload();
    await expect(page).toHaveURL(/\/evaluation$/);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: /Agent Evaluation & Benchmarks/i,
      })
    ).toBeVisible();
    await expect(nav.getByRole("button", { name: "Evaluation" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    // Browser Back: /evaluation -> /learning-history -> /memory -> /chat
    await page.goBack();
    await expect(page).toHaveURL(/\/learning-history$/);
    await expect(nav.getByRole("button", { name: "Learning History" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    await page.goBack();
    await expect(page).toHaveURL(/\/memory$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Agent Memory" })
    ).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Chat with Agent" })
    ).toBeVisible();

    // Browser Forward: /chat -> /memory
    await page.goForward();
    await expect(page).toHaveURL(/\/memory$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Agent Memory" })
    ).toBeVisible();

    sandbox.assertCleanRun();
  });

  test("preserves Chat state across non-reloading Back/Forward SPA switches", async ({
    page,
  }) => {
    const sandbox = await setupRoutingSandbox(page);
    await page.setViewportSize({ width: 1366, height: 768 });

    await page.goto("/chat");
    await page.getByLabel("Chat message input").fill("Keep draft across Back");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(
      page.getByText("Mocked reply across route navigation.")
    ).toBeVisible();

    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await nav.getByRole("button", { name: "Memory" }).click();
    await expect(page).toHaveURL(/\/memory$/);

    await page.goBack();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(
      page.getByText("Mocked reply across route navigation.")
    ).toBeVisible();

    sandbox.assertCleanRun();
  });

  test("supports direct URL entry for every supported page and handles unknown URLs cleanly", async ({
    page,
  }) => {
    const sandbox = await setupRoutingSandbox(page);
    await page.setViewportSize({ width: 1366, height: 768 });

    const routes = [
      { path: "/dashboard", heading: "Agent Dashboard", navLabel: "Dashboard" },
      { path: "/chat", heading: "Chat with Agent", navLabel: "Chat" },
      { path: "/memory", heading: "Agent Memory", navLabel: "Memory" },
      { path: "/learning-history", heading: "Learning History", navLabel: "Learning History" },
      { path: "/evaluation", heading: "Agent Evaluation & Benchmarks", navLabel: "Evaluation" },
    ];

    const nav = page.getByRole("navigation", { name: "Primary navigation" });

    for (const r of routes) {
      await page.goto(r.path);
      await expect(page).toHaveURL(new RegExp(`${r.path}$`));
      await expect(
        page.getByRole("heading", { level: 1, name: r.heading })
      ).toBeVisible();
      await expect(nav.getByRole("button", { name: r.navLabel })).toHaveAttribute(
        "aria-current",
        "page"
      );
    }

    // Unsupported route stays at its URL, shows Not Found, and does not highlight Dashboard
    await page.goto("/unsupported-page");
    await expect(page).toHaveURL(/\/unsupported-page$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Page not found" })
    ).toBeVisible();
    await expect(page.getByText("/unsupported-page")).toBeVisible();
    await expect(nav.getByRole("button", { name: "Dashboard" })).not.toHaveAttribute(
      "aria-current",
      "page"
    );

    // Return to Dashboard button navigates to /dashboard
    await page.getByRole("button", { name: "Return to Dashboard" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Agent Dashboard" })
    ).toBeVisible();
    await expect(nav.getByRole("button", { name: "Dashboard" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    sandbox.assertCleanRun();
  });

  test("mobile navigation updates routes and handles unknown route recovery cleanly", async ({
    page,
  }) => {
    const sandbox = await setupRoutingSandbox(page);
    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto("/nonexistent-mobile");
    await expect(
      page.getByRole("heading", { level: 1, name: "Page not found" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Open navigation menu" }).click();
    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await nav.getByRole("button", { name: "Memory" }).click();

    await expect(page).toHaveURL(/\/memory$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Agent Memory" })
    ).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/\/nonexistent-mobile$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Page not found" })
    ).toBeVisible();

    await page.getByRole("button", { name: "Return to Dashboard" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Agent Dashboard" })
    ).toBeVisible();

    sandbox.assertCleanRun();
  });

  test("defers loading Chat & Markdown modules until /chat is visited", async ({
    page,
  }) => {
    const sandbox = await setupRoutingSandbox(page);
    await page.setViewportSize({ width: 1366, height: 768 });

    const moduleRequests = [];
    page.on("request", (req) => {
      const url = req.url();
      if (url.startsWith("http://localhost:5173/")) {
        moduleRequests.push(url);
      }
    });

    await page.goto("/dashboard");
    await expect(
      page.getByRole("heading", { level: 1, name: "Agent Dashboard" })
    ).toBeVisible();

    // Neither Chat module nor react-markdown should load while on Dashboard
    expect(
      moduleRequests.some((u) => /\/Chat(\.jsx|-)|react-markdown/.test(u))
    ).toBe(false);

    // Navigating to Chat triggers on-demand load and renders Chat cleanly
    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await nav.getByRole("button", { name: "Chat" }).click();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Chat with Agent" })
    ).toBeVisible();

    expect(
      moduleRequests.some((u) => /\/Chat(\.jsx|-)|react-markdown/.test(u))
    ).toBe(true);

    sandbox.assertCleanRun();
  });
});
