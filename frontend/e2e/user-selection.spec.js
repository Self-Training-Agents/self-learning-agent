import { expect, test } from "@playwright/test";

function fulfillJson(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

test.describe("Shared user selection & API error consistency", () => {
  test("switches active user from sidebar across Dashboard, Chat, Memory, and Evaluation with isolated Chat sessions", async ({
    page,
  }) => {
    const unmockedMutations = [];
    const pageErrors = [];
    const consoleErrors = [];
    const chatRequests = [];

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
      if (method === "GET" && pathname === "/memories/demo_user") {
        await fulfillJson(route, {
          user_id: "demo_user",
          count: 1,
          memories: [
            {
              id: 1,
              content: "Demo prefers TypeScript.",
              type: "preference",
              scope: "frontend",
              created_at: "2026-12-01T10:00:00Z",
              updated_at: "2026-12-01T10:00:00Z",
            },
          ],
        });
        return;
      }
      if (method === "GET" && pathname === "/memories/alice") {
        await fulfillJson(route, {
          user_id: "alice",
          count: 2,
          memories: [
            {
              id: 11,
              content: "Alice prefers Rust systems code.",
              type: "preference",
              scope: "systems",
              created_at: "2026-12-02T10:00:00Z",
              updated_at: "2026-12-02T10:00:00Z",
            },
            {
              id: 12,
              content: "Alice runs benchmarks weekly.",
              type: "habit",
              scope: "workflow",
              created_at: "2026-12-02T11:00:00Z",
              updated_at: "2026-12-02T11:00:00Z",
            },
          ],
        });
        return;
      }
      if (method === "GET" && pathname === "/learning/history") {
        await fulfillJson(route, {
          statistics: {
            total_interactions: 5,
            positive_feedback: 2,
            negative_feedback: 0,
            total_proposals: 0,
            accepted_proposals: 0,
            rejected_proposals: 0,
            inconclusive_proposals: 0,
            active_rules_count: 0,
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
        await fulfillJson(route, { total: 0, stats: { total_feedback: 0 }, feedback: [] });
        return;
      }
      if (method === "GET" && pathname === "/evaluation/retrieval") {
        await fulfillJson(route, {
          metrics: {
            baseline_success_rate: 53.33,
            contextual_success_rate: 100.0,
            baseline_ir: { k: 3, precision_at_k: 0.4, recall_at_k: 0.5, mrr: 0.5, hit_rate: 0.5 },
            contextual_ir: { k: 3, precision_at_k: 0.9, recall_at_k: 1.0, mrr: 1.0, hit_rate: 1.0 },
          },
          results: [],
        });
        return;
      }
      if (method === "GET" && pathname === "/documents") {
        await fulfillJson(route, { count: 0, documents: [] });
        return;
      }
      if (method === "GET" && pathname.startsWith("/sessions/")) {
        await fulfillJson(route, { user_id: "any", session_id: "s1", count: 0, messages: [] });
        return;
      }
      if (method === "POST" && pathname === "/chat") {
        const body = JSON.parse(request.postData() || "{}");
        chatRequests.push(body);
        await fulfillJson(route, {
          response: `Reply for ${body.user_id}: ${body.message}`,
          interaction_id: `int-${chatRequests.length}`,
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

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/dashboard");

    // Default user is demo_user
    await expect(page.getByText("Memories (demo_user): 1 | Refined: 0")).toBeVisible();
    const sidebarInput = page.getByRole("textbox", { name: "Active profile" });
    await expect(sidebarInput).toHaveValue("demo_user");

    // Send a message as demo_user in Chat
    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await nav.getByRole("button", { name: "Chat" }).click();
    await expect(page.getByText("User: demo_user")).toBeVisible();
    await page.getByLabel("Chat message input").fill("Hello from demo");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("Reply for demo_user: Hello from demo")).toBeVisible();

    // Switch global active user to alice while on Chat -> isolated Chat session starts
    await sidebarInput.fill("alice");
    await page.getByRole("button", { name: "Apply active profile" }).click();

    await expect(page.getByText("User: alice")).toBeVisible();
    await expect(page.getByText("Start a conversation with your agent...")).toBeVisible();
    await expect(page.getByText("Reply for demo_user: Hello from demo")).toBeHidden();

    await page.getByLabel("Chat message input").fill("Hello from alice");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("Reply for alice: Hello from alice")).toBeVisible();

    expect(chatRequests).toHaveLength(2);
    expect(chatRequests[0].user_id).toBe("demo_user");
    expect(chatRequests[1].user_id).toBe("alice");
    expect(chatRequests[0].session_id).not.toBe(chatRequests[1].session_id);

    // Dashboard, Memory, and Evaluation all reflect alice
    await nav.getByRole("button", { name: "Dashboard" }).click();
    await expect(page.getByText("Memories (alice): 2 | Refined: 0")).toBeVisible();

    await nav.getByRole("button", { name: "Evaluation" }).click();
    await expect(page.getByText("Stored Memories (alice)")).toBeVisible();

    await nav.getByRole("button", { name: "Memory" }).click();
    await expect(page.getByText("Alice prefers Rust systems code.")).toBeVisible();

    // Switching inside Memory syncs back to sidebar and Dashboard
    await page.getByLabel("User ID").fill("demo_user");
    await page.getByRole("button", { name: "Switch" }).click();
    await expect(page.getByText("Demo prefers TypeScript.")).toBeVisible();
    await expect(sidebarInput).toHaveValue("demo_user");

    expect(unmockedMutations).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test("Dashboard displays parsed backend error details consistently on failed API responses", async ({
    page,
  }) => {
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message || String(err)));

    await page.route("http://127.0.0.1:8000/**", async (route) => {
      const request = route.request();
      const pathname = new URL(request.url()).pathname;

      if (pathname === "/health") {
        await fulfillJson(route, { status: "healthy" });
        return;
      }
      if (pathname.startsWith("/memories/")) {
        await fulfillJson(
          route,
          { detail: "Memory backend temporarily unavailable" },
          503
        );
        return;
      }
      if (pathname === "/learning/history") {
        await fulfillJson(
          route,
          { detail: [{ msg: "Learning validation snapshot busy" }] },
          422
        );
        return;
      }
      await route.abort();
    });

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/dashboard");

    await expect(
      page.getByText("Memory backend temporarily unavailable")
    ).toBeVisible();
    await expect(
      page.getByText("Learning validation snapshot busy")
    ).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
