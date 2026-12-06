import { expect, test } from "@playwright/test";

function fulfillJson(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function setupChatSandbox(page, chatHandler) {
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

    if (pathname === "/chat" && method === "POST" && chatHandler) {
      await chatHandler({ route, request, url, pathname });
      return;
    }

    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      unmockedMutations.push(`${method} ${pathname}`);
      await route.abort("failed");
      return;
    }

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
        count: 0,
        memories: [],
      });
    }
    if (pathname === "/learning/history") {
      return fulfillJson(route, {
        metrics: {
          total_feedback: 0,
          positive_feedback: 0,
          negative_feedback: 0,
          neutral_feedback: 0,
          total_proposals: 0,
          accepted_proposals: 0,
          rejected_proposals: 0,
          inconclusive_proposals: 0,
          active_rules_count: 0,
          acceptance_rate: 0,
          before_learning_avg_score: 0,
          after_learning_avg_score: 0,
          behavioral_consistency: 0,
          improvement_retention_rate: 0,
          repeated_mistake_frequency: {},
        },
        active_guidance: [],
        rejected_rules: [],
        proposals: [],
      });
    }
    if (pathname === "/learning/guidance") {
      return fulfillJson(route, { total: 0, active_count: 0, guidance: [] });
    }
    if (pathname === "/feedback") {
      return fulfillJson(route, { total: 0, stats: {}, feedback: [] });
    }
    if (pathname.startsWith("/sessions/")) {
      return fulfillJson(route, {
        user_id: "demo_user",
        session_id: "mock_session",
        count: 0,
        messages: [],
      });
    }

    return fulfillJson(route, {});
  });

  return {
    assertNoErrors() {
      expect(unmockedMutations).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    },
  };
}

test.describe("Step 4G — Chat retrieval toggles, cancellation, and latency", () => {
  test("sends selected use_rag and use_memory settings, isolates preferences per user, and displays client latency", async ({
    page,
  }) => {
    const recordedPayloads = [];

    const sandbox = await setupChatSandbox(page, async ({ route, request }) => {
      const body = request.postDataJSON();
      recordedPayloads.push(body);
      await new Promise((r) => setTimeout(r, 60));
      await fulfillJson(route, {
        interaction_id: `e2e-ctrl-${recordedPayloads.length}`,
        response: `Reply for ${body.user_id} (RAG=${body.use_rag}, Memory=${body.use_memory}).`,
        memories_used: [],
        rag_chunks_used: [],
        applied_guidance: [],
        memory_extracted: null,
        latency_ms: 420,
      });
    });

    await page.goto("/chat");
    await expect(
      page.getByText("Start a conversation with your agent...")
    ).toBeVisible();

    const ragToggle = page.getByRole("button", {
      name: /Knowledge Docs \(RAG\)/i,
    });
    const memoryToggle = page.getByRole("button", {
      name: /Memory Context/i,
    });

    await expect(ragToggle).toHaveAttribute("aria-pressed", "true");
    await expect(memoryToggle).toHaveAttribute("aria-pressed", "true");

    // Disable RAG for demo_user
    await ragToggle.click();
    await expect(ragToggle).toHaveAttribute("aria-pressed", "false");

    const input = page.getByLabel("Chat message input");
    await input.fill("Answer without RAG docs");
    await page.getByRole("button", { name: "Send message" }).click();

    await expect(
      page.getByText("Reply for demo_user (RAG=false, Memory=true).")
    ).toBeVisible();
    await expect(page.getByTestId("chat-response-latency")).toContainText(
      /^Response time: \d+(?:\.\d{2})? (ms|s)$/
    );

    expect(recordedPayloads[0]).toMatchObject({
      user_id: "demo_user",
      message: "Answer without RAG docs",
      use_rag: false,
      use_memory: true,
    });

    // Switch active user in sidebar -> alice_dev starts with defaults (true/true)
    const profileInput = page.getByRole("textbox", { name: "Active profile" });
    const applyProfileBtn = page.getByRole("button", {
      name: "Apply active profile",
    });
    await profileInput.fill("alice_dev");
    await applyProfileBtn.click();
    await expect(page.getByText("User: alice_dev")).toBeVisible();
    await expect(ragToggle).toHaveAttribute("aria-pressed", "true");
    await expect(memoryToggle).toHaveAttribute("aria-pressed", "true");

    // Toggle Memory off for alice_dev and send
    await memoryToggle.click();
    await input.fill("Alice question");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(
      page.getByText("Reply for alice_dev (RAG=true, Memory=false).")
    ).toBeVisible();

    expect(recordedPayloads[1]).toMatchObject({
      user_id: "alice_dev",
      message: "Alice question",
      use_rag: true,
      use_memory: false,
    });

    // Switch back to demo_user -> demo_user still has RAG off, Memory on
    await profileInput.fill("demo_user");
    await applyProfileBtn.click();
    await expect(page.getByText("User: demo_user")).toBeVisible();
    await expect(ragToggle).toHaveAttribute("aria-pressed", "false");
    await expect(memoryToggle).toHaveAttribute("aria-pressed", "true");

    sandbox.assertNoErrors();
  });

  test("cancels an active request with Stop Generating cleanly without error alert or latency display", async ({
    page,
  }) => {
    let resolveDelayedRoute;

    const sandbox = await setupChatSandbox(page, async ({ route }) => {
      await new Promise((resolve) => {
        resolveDelayedRoute = resolve;
      });
      await fulfillJson(route, {
        interaction_id: "e2e-cancelled-1",
        response: "Late server response that must not appear.",
        memories_used: [],
        rag_chunks_used: [],
        applied_guidance: [],
        memory_extracted: null,
      }).catch(() => {});
    });

    await page.goto("/chat");
    await expect(
      page.getByText("Start a conversation with your agent...")
    ).toBeVisible();

    const input = page.getByLabel("Chat message input");
    await input.fill("Stream something slowly");
    await page.getByRole("button", { name: "Send message" }).click();

    await expect(page.getByText("Agent is thinking...")).toBeVisible();
    const stopBtn = page.getByRole("button", { name: "Stop generating" });
    await expect(stopBtn).toBeVisible();
    await stopBtn.click();

    await expect(page.getByText("Agent is thinking...")).toBeHidden();
    await expect(
      page.getByText("Response generation stopped.")
    ).toBeVisible();
    await expect(input).toBeEnabled();
    await expect(page.getByText(/Request Failed:/i)).toHaveCount(0);
    await expect(page.getByTestId("chat-response-latency")).toHaveCount(0);

    if (resolveDelayedRoute) {
      resolveDelayedRoute();
      await page.waitForTimeout(80);
    }
    await expect(
      page.getByText("Late server response that must not appear.")
    ).toHaveCount(0);

    sandbox.assertNoErrors();
  });
});
