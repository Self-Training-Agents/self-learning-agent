import { expect, test } from "@playwright/test";

function fulfillJson(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

test.describe("Memory & Feedback pagination browser workflows", () => {
  test("Memory page paginates 20 items per page, deletes last item on Page 2, and resets on filter/search", async ({
    page,
  }) => {
    const unmockedMutations = [];
    const pageErrors = [];
    const consoleErrors = [];

    page.on("pageerror", (err) => pageErrors.push(err.message || String(err)));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    let memories = Array.from({ length: 21 }, (_, i) => ({
      id: i + 1,
      content: `E2E memory record #${i + 1}`,
      type: i < 20 ? "preference" : "skill",
      scope: i === 20 ? "systems" : "general",
      importance: 0.8,
      confidence: 0.9,
      created_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-01T10:00:00Z",
      last_used_at: null,
    }));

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
          count: memories.length,
          memories,
        });
        return;
      }
      if (method === "DELETE" && pathname === "/memories/demo_user/21") {
        memories = memories.filter((m) => m.id !== 21);
        await fulfillJson(route, { success: true, user_id: "demo_user", deleted_id: 21 });
        return;
      }
      if (method === "GET" && pathname === "/learning/history") {
        await fulfillJson(route, { statistics: {}, active_guidance: [], proposals: [] });
        return;
      }
      if (method === "GET" && pathname === "/documents") {
        await fulfillJson(route, { count: 0, documents: [] });
        return;
      }

      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        unmockedMutations.push(`${method} ${pathname}`);
        await route.abort();
        return;
      }

      await fulfillJson(route, { detail: `Unhandled ${method} ${pathname}` }, 404);
    });

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/memory");

    await expect(
      page.getByText("E2E memory record #1", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText("E2E memory record #20", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText("E2E memory record #21", { exact: true })
    ).toBeHidden();

    const pagination = page.getByRole("navigation", { name: "Memory pagination" });
    await expect(pagination).toContainText("Page 1 of 2");

    const prevBtn = page.getByRole("button", { name: "Previous memories page" });
    const nextBtn = page.getByRole("button", { name: "Next memories page" });
    await expect(prevBtn).toBeDisabled();
    await expect(nextBtn).toBeEnabled();

    await nextBtn.click();
    await expect(page.getByText("E2E memory record #21")).toBeVisible();
    await expect(pagination).toContainText("Page 2 of 2");
    await expect(nextBtn).toBeDisabled();

    // Filtering to Skill from Page 2 resets cleanly to Page 1
    await page.getByRole("button", { name: "Skill" }).click();
    await expect(page.getByText("E2E memory record #21")).toBeVisible();
    await expect(pagination).toBeHidden();

    // Clear filter -> return to Page 2 -> delete record #21 -> clamps cleanly to Page 1
    await page.getByRole("button", { name: "All" }).click();
    await nextBtn.click();
    await expect(page.getByText("E2E memory record #21")).toBeVisible();
    await page.getByRole("button", { name: "Delete memory" }).click();

    await expect(
      page.getByText("E2E memory record #21", { exact: true })
    ).toBeHidden();
    await expect(
      page.getByText("E2E memory record #20", { exact: true })
    ).toBeVisible();
    await expect(page.getByText("Showing 20 of 20")).toBeVisible();

    expect(unmockedMutations).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test("Learning History loads more than 50 feedback records via offset pagination", async ({
    page,
  }) => {
    const unmockedMutations = [];
    const pageErrors = [];
    const consoleErrors = [];

    page.on("pageerror", (err) => pageErrors.push(err.message || String(err)));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    const allFeedback = Array.from({ length: 62 }, (_, i) => ({
      feedback_id: `fb-e2e-page-${i + 1}`,
      rating: "negative",
      failure_category: "preference_conflict",
      user_id: "demo_user",
      query: `Paginated feedback query #${i + 1}`,
      comment: `Detail #${i + 1}`,
      timestamp: "2026-12-02T11:30:00Z",
    }));

    await page.route("http://127.0.0.1:8000/**", async (route) => {
      const request = route.request();
      const method = request.method();
      const url = new URL(request.url());
      const pathname = url.pathname;

      if (method === "GET" && pathname.startsWith("/memories/")) {
        await fulfillJson(route, { user_id: "demo_user", count: 0, memories: [] });
        return;
      }
      if (method === "GET" && pathname === "/learning/history") {
        await fulfillJson(route, {
          statistics: {
            total_interactions: 70,
            total_feedback: 62,
            positive_feedback: 0,
            negative_feedback: 62,
            total_proposals: 0,
            accepted_proposals: 0,
            rejected_proposals: 0,
            inconclusive_proposals: 0,
            acceptance_rate: 0,
            repeated_mistake_frequency: {},
          },
          active_guidance: [],
          proposals: [],
        });
        return;
      }
      if (method === "GET" && pathname === "/learning/guidance") {
        await fulfillJson(route, { total: 0, active_count: 0, guidance: [] });
        return;
      }
      if (method === "GET" && pathname === "/feedback") {
        const limit = Number(url.searchParams.get("limit") || 50);
        const offset = Number(url.searchParams.get("offset") || 0);
        await fulfillJson(route, {
          total: allFeedback.length,
          stats: { total_feedback: allFeedback.length },
          feedback: allFeedback.slice(offset, offset + limit),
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

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/learning-history");

    await page.getByRole("button", { name: /Behavioral Self-Improvement/i }).click();
    await expect(
      page.getByText(/Showing 50 of 62 total entries/i)
    ).toBeVisible();
    await expect(page.getByText("Paginated feedback query #50")).toBeVisible();
    await expect(page.getByText("Paginated feedback query #62")).toBeHidden();

    const loadMoreBtn = page.getByRole("button", { name: "Load More Feedback" });
    await expect(loadMoreBtn).toBeVisible();
    await loadMoreBtn.click();

    await expect(page.getByText("Paginated feedback query #62")).toBeVisible();
    await expect(
      page.getByText(/Showing 62 of 62 total entries/i)
    ).toBeVisible();
    await expect(loadMoreBtn).toBeHidden();

    expect(unmockedMutations).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
