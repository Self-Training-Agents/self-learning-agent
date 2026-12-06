import { expect, test } from "@playwright/test";

function fulfillJson(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function setupEvaluationSandbox(page, { geminiConfigured = true, onHeldOut }) {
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

    if (pathname === "/evaluation/held-out" && method === "POST" && onHeldOut) {
      await onHeldOut({ route, request });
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
        gemini_configured: geminiConfigured,
      });
    }
    if (pathname.startsWith("/memories/")) {
      return fulfillJson(route, {
        user_id: "demo_user",
        count: 2,
        memories: [{ id: 1 }, { id: 2 }],
      });
    }
    if (pathname === "/learning/history") {
      return fulfillJson(route, {
        statistics: {
          total_proposals: 1,
          accepted_proposals: 1,
          rejected_proposals: 0,
        },
        active_guidance: ["Respond concisely."],
        proposals: [],
      });
    }
    if (pathname === "/evaluation/retrieval") {
      return fulfillJson(route, {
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
      });
    }

    return fulfillJson(route, {});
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

test.describe("Step 4H — Evaluation Live LLM controls and results", () => {
  test("toggles Live Gemini + LLM Judge on, prevents duplicate submits, and distinguishes live results from static benchmark", async ({
    page,
  }) => {
    const heldOutBodies = [];
    let releaseEval;

    const sandbox = await setupEvaluationSandbox(page, {
      geminiConfigured: true,
      onHeldOut: async ({ route, request }) => {
        heldOutBodies.push(request.postDataJSON());
        await new Promise((resolve) => {
          releaseEval = resolve;
        });
        await fulfillJson(route, {
          total_cases: 60,
          mode: "live_llm_judge",
          evaluator_model: "gemini-2.5-flash",
          active_guidance_count: 1,
          regression_rate: 3.33,
          baseline_score: 70.5,
          after_learning_score: 91.25,
          improvement: 20.75,
          criteria_comparison: [
            {
              metric: "query_relevance",
              baseline: 72.0,
              after_learning: 93.0,
              difference: 21.0,
            },
          ],
          category_breakdown: {
            memory_recall: {
              count: 15,
              baseline: 69.0,
              after_learning: 91.0,
              difference: 22.0,
            },
          },
        });
      },
    });

    await page.goto("/evaluation");
    await expect(page.getByText("Connected (Online)")).toBeVisible();

    const liveToggle = page.getByRole("button", {
      name: /Live Gemini \+ LLM Judge/i,
    });
    await expect(liveToggle).toBeEnabled();
    await expect(liveToggle).toHaveAttribute("aria-pressed", "false");

    await liveToggle.click();
    await expect(liveToggle).toHaveAttribute("aria-pressed", "true");
    await expect(liveToggle).toHaveText("Live Gemini + LLM Judge: On");

    const runBtn = page.getByRole("button", {
      name: /Run Held-Out Suite \(60\)|Running Live LLM Eval\.\.\./,
    });
    await runBtn.click();

    await expect(runBtn).toBeDisabled();
    await expect(runBtn).toHaveText("Running Live LLM Eval...");
    await expect(liveToggle).toBeDisabled();
    expect(heldOutBodies).toEqual([{ use_live_llm: true, use_llm_judge: true }]);

    releaseEval();

    await expect(page.getByTestId("held-out-mode-badge")).toHaveText(
      "Live LLM Judge"
    );
    const resultsCard = page.getByTestId("held-out-results-card");
    await expect(resultsCard.getByText("gemini-2.5-flash")).toBeVisible();
    await expect(resultsCard.getByText("3.33%", { exact: true })).toBeVisible();
    await expect(resultsCard.getByText("+20.75 pp")).toBeVisible();
    await expect(resultsCard.getByText("Category Breakdown")).toBeVisible();
    await expect(page.getByText("Static Benchmark Data")).toBeVisible();

    sandbox.assertNoErrors();
  });

  test("disables Live LLM toggle when Gemini is not configured and recovers from API errors via Retry", async ({
    page,
  }) => {
    let attempts = 0;

    const sandbox = await setupEvaluationSandbox(page, {
      geminiConfigured: false,
      onHeldOut: async ({ route, request }) => {
        attempts += 1;
        expect(request.postDataJSON()).toEqual({ use_llm_judge: false });
        if (attempts === 1) {
          await fulfillJson(
            route,
            { detail: "Simulated held-out evaluation timeout" },
            504
          );
          return;
        }
        await fulfillJson(route, {
          total_cases: 60,
          mode: "deterministic_rubric",
          evaluator_model: "deterministic_rubric",
          active_guidance_count: 1,
          regression_rate: null,
          baseline_score: 75.0,
          after_learning_score: 88.0,
          improvement: 13.0,
          criteria_comparison: [],
        });
      },
    });

    await page.goto("/evaluation");
    await expect(page.getByText("Connected (Online)")).toBeVisible();

    const liveToggle = page.getByRole("button", {
      name: /Live Gemini \+ LLM Judge/i,
    });
    await expect(liveToggle).toBeDisabled();
    await expect(
      page.getByText(/Live LLM & LLM Judge unavailable/i)
    ).toBeVisible();

    const runBtn = page.getByRole("button", {
      name: "Run Held-Out Suite (60)",
    });
    await runBtn.click();

    await expect(
      page.getByText("Simulated held-out evaluation timeout")
    ).toBeVisible();

    await page
      .getByRole("button", { name: "Retry Held-Out Evaluation" })
      .click();

    await expect(page.getByTestId("held-out-mode-badge")).toHaveText(
      "Offline Deterministic Rubric"
    );
    await expect(page.getByTestId("held-out-results-card")).toContainText(
      "Regression Rate: —"
    );
    expect(attempts).toBe(2);

    sandbox.assertNoErrors({ allowConsoleErrors: true });
  });
});
