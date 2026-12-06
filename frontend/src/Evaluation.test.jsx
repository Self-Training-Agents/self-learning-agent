import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Evaluation from "./Evaluation";

const SAMPLE_RETRIEVAL_EVAL = {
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

const SAMPLE_LEARNING_HISTORY = {
  statistics: {
    total_proposals: 2,
    accepted_proposals: 1,
    rejected_proposals: 1,
  },
  active_guidance: [
    "Always check competitive programming preferences for contest queries.",
  ],
  proposals: [
    {
      proposal_id: "prop-1",
      proposed_rule: "Always check competitive programming preferences for contest queries.",
      status: "accepted",
      rejection_reason: null,
      validation_results: {
        baseline_score: 72,
        candidate_score: 88,
        improvement: 16,
        passed_cases: 9,
        total_cases: 10,
        regressions: [],
      },
    },
    {
      proposal_id: "prop-2",
      proposed_rule: "Always use Java for every task.",
      status: "rejected",
      rejection_reason: "Regression detected on Python cases.",
      validation_results: {
        baseline_score: 80,
        candidate_score: 60,
        improvement: -20,
        passed_cases: 6,
        total_cases: 10,
        regressions: ["val_py_01"],
      },
    },
  ],
};

const SAMPLE_HELD_OUT = {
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
    {
      metric: "instruction_adherence",
      baseline: 72.0,
      after_learning: 88.0,
      difference: 16.0,
    },
  ],
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockDiagnosticsFetch({
  healthRes = () => jsonResponse({ status: "healthy", database: "connected" }),
  memoriesRes = () =>
    jsonResponse({
      user_id: "demo_user",
      count: 3,
      memories: [{ id: 1 }, { id: 2 }, { id: 3 }],
    }),
  learningRes = () => jsonResponse(SAMPLE_LEARNING_HISTORY),
  retrievalRes = () => jsonResponse(SAMPLE_RETRIEVAL_EVAL),
  onPost = null,
} = {}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
    const target = String(url);
    if (options?.method === "POST" && onPost) {
      return onPost(target, options);
    }
    if (target.endsWith("/health")) return healthRes(target, options);
    if (target.includes("/memories/")) return memoriesRes(target, options);
    if (target.endsWith("/learning/history")) return learningRes(target, options);
    if (target.endsWith("/evaluation/retrieval")) return retrievalRes(target, options);
    throw new Error(`Unexpected fetch URL: ${target}`);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Evaluation component", () => {
  describe("A. Initial loading and diagnostics", () => {
    it("renders loading state while requests are pending and displays diagnostics on success", async () => {
      let resolveHealth;
      vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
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
              count: 3,
              memories: [{ id: 1 }, { id: 2 }, { id: 3 }],
            })
          );
        }
        if (target.endsWith("/learning/history")) {
          return Promise.resolve(jsonResponse(SAMPLE_LEARNING_HISTORY));
        }
        return Promise.resolve(jsonResponse(SAMPLE_RETRIEVAL_EVAL));
      });

      render(<Evaluation userId="demo_user" />);

      expect(
        screen.getByRole("heading", { name: /Agent Evaluation & Benchmarks/i })
      ).toBeInTheDocument();
      expect(screen.getAllByText("Probing...")).toHaveLength(2);
      expect(
        screen.getByRole("button", { name: "Run Optimization & Validation" })
      ).toBeDisabled();
      expect(
        screen.getByRole("button", { name: "Run Held-Out Suite (60)" })
      ).toBeDisabled();

      resolveHealth(jsonResponse({ status: "healthy" }));

      expect(await screen.findByText("Connected (Online)")).toBeInTheDocument();
      expect(screen.getByText("Available")).toBeInTheDocument();
      expect(screen.getByText("Stored Memories (demo_user)").closest("div")).toHaveTextContent("3");
      expect(
        screen.getByRole("button", { name: "Run Held-Out Suite (60)" })
      ).toBeEnabled();
      expect(
        screen.getByRole("button", { name: "Run Optimization & Validation" })
      ).toBeEnabled();
    });

    it("displays an offline state when the backend is unreachable", async () => {
      mockDiagnosticsFetch({
        healthRes: () => Promise.reject(new Error("Failed to fetch")),
      });

      render(<Evaluation userId="demo_user" />);

      expect(await screen.findByText("Offline / Unreachable")).toBeInTheDocument();
      expect(screen.getByText("Unavailable")).toBeInTheDocument();
      expect(screen.getByText(/Server is currently offline/i)).toBeInTheDocument();
      expect(
        screen.getByText("Learning validation unavailable while backend is offline.")
      ).toBeInTheDocument();
      expect(
        screen.getByText("Live retrieval IR metrics unavailable while backend is offline.")
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Run Held-Out Suite (60)" })
      ).toBeDisabled();
    });

    it("displays readable error messages when diagnostic API requests fail", async () => {
      mockDiagnosticsFetch({
        memoriesRes: () => jsonResponse({ detail: "Memory database error" }, 500),
        learningRes: () => jsonResponse({ detail: "Learning history unavailable" }, 503),
        retrievalRes: () => jsonResponse({ detail: "Evaluation scenarios file not found." }, 404),
      });

      render(<Evaluation userId="demo_user" />);

      expect(await screen.findByText("Connected (Online)")).toBeInTheDocument();
      expect(screen.getByText("Memory database error")).toBeInTheDocument();
      expect(screen.getByText("Learning history unavailable")).toBeInTheDocument();
      expect(screen.getByText("Evaluation scenarios file not found.")).toBeInTheDocument();
    });
  });

  describe("B. Retrieval evaluation", () => {
    it("displays Precision@3, Recall@3, MRR, and Hit Rate accurately", async () => {
      mockDiagnosticsFetch();

      render(<Evaluation userId="demo_user" />);

      const irHeading = await screen.findByText(/Live Retrieval IR Metrics \(Top-3\)/i);
      const irSection = irHeading.closest("div.rounded-xl");
      expect(irSection).not.toBeNull();

      const precisionCard = within(irSection).getByText("Precision@3").closest("div");
      expect(precisionCard).toHaveTextContent("0.933");
      expect(precisionCard).toHaveTextContent("Baseline: 0.412");

      const recallCard = within(irSection).getByText("Recall@3").closest("div");
      expect(recallCard).toHaveTextContent("1.000");
      expect(recallCard).toHaveTextContent("Baseline: 0.533");

      const mrrCard = within(irSection).getByText("MRR").closest("div");
      expect(mrrCard).toHaveTextContent("1.000");
      expect(mrrCard).toHaveTextContent("Baseline: 0.556");

      const hitCard = within(irSection).getByText("Hit Rate").closest("div");
      expect(hitCard).toHaveTextContent("1.000");
      expect(hitCard).toHaveTextContent("Baseline: 0.533");
    });

    it("renders safe placeholders without misleading metrics when retrieval IR data is missing or unavailable", async () => {
      mockDiagnosticsFetch({
        retrievalRes: () =>
          jsonResponse({
            metrics: {
              baseline_success_rate: 0,
              contextual_success_rate: 0,
            },
            results: [],
          }),
      });

      render(<Evaluation userId="demo_user" />);

      const irHeading = await screen.findByText(/Live Retrieval IR Metrics/i);
      const irSection = irHeading.closest("div.rounded-xl");
      const mrrCard = within(irSection).getByText("MRR").closest("div");
      expect(mrrCard).toHaveTextContent("—");
      expect(mrrCard).toHaveTextContent("Baseline: —");
    });
  });

  describe("C. Held-out evaluation", () => {
    it("calls POST /evaluation/held-out with use_llm_judge: false, shows loading state, and formats regression_rate without 100x scaling", async () => {
      const user = userEvent.setup();
      let resolveHeldOut;
      const heldOutPromise = new Promise((resolve) => {
        resolveHeldOut = resolve;
      });

      const fetchSpy = mockDiagnosticsFetch({
        onPost: (target) => {
          if (target.endsWith("/evaluation/held-out")) {
            return heldOutPromise;
          }
          throw new Error(`Unexpected POST: ${target}`);
        },
      });

      render(<Evaluation userId="demo_user" />);

      const runBtn = await screen.findByRole("button", {
        name: "Run Held-Out Suite (60)",
      });
      await waitFor(() => expect(runBtn).toBeEnabled());

      await user.click(runBtn);

      expect(runBtn).toBeDisabled();
      expect(runBtn).toHaveTextContent("Running 60 Cases...");

      resolveHeldOut(jsonResponse(SAMPLE_HELD_OUT));

      expect(
        await screen.findByText("Live Held-Out Suite Results (60 Scenarios)")
      ).toBeInTheDocument();
      expect(screen.getByText("5.0%")).toBeInTheDocument();
      expect(screen.queryByText("500.0%")).not.toBeInTheDocument();
      expect(screen.getByText("89.2%")).toBeInTheDocument();
      expect(screen.getByText(/query relevance/i)).toBeInTheDocument();
      expect(screen.getByText("+14.5")).toBeInTheDocument();

      const postCall = fetchSpy.mock.calls.find(
        ([u, opts]) =>
          String(u).endsWith("/evaluation/held-out") && opts?.method === "POST"
      );
      expect(postCall).toBeDefined();
      expect(JSON.parse(postCall[1].body)).toEqual({ use_llm_judge: false });
      expect(runBtn).toBeEnabled();
    });

    it("handles non-JSON and FastAPI validation errors safely on held-out evaluation", async () => {
      const user = userEvent.setup();
      let attempt = 0;

      mockDiagnosticsFetch({
        onPost: async (target) => {
          if (target.endsWith("/evaluation/held-out")) {
            attempt += 1;
            if (attempt === 1) {
              return new Response("<html>Bad Gateway</html>", { status: 502 });
            }
            return jsonResponse(
              {
                detail: [
                  { msg: "Input should be a valid boolean" },
                  { detail: "Invalid judge flag" },
                ],
              },
              422
            );
          }
          throw new Error(`Unexpected POST: ${target}`);
        },
      });

      render(<Evaluation userId="demo_user" />);

      const runBtn = await screen.findByRole("button", {
        name: "Run Held-Out Suite (60)",
      });
      await waitFor(() => expect(runBtn).toBeEnabled());

      await user.click(runBtn);
      expect(
        await screen.findByText("Held-out evaluation failed (502)")
      ).toBeInTheDocument();

      await user.click(runBtn);
      expect(
        await screen.findByText(
          "Input should be a valid boolean; Invalid judge flag"
        )
      ).toBeInTheDocument();
      expect(screen.queryByText("[object Object]")).not.toBeInTheDocument();
      expect(runBtn).toBeEnabled();
    });
  });

  describe("D. Optimization", () => {
    it("runs optimization, displays loading state, and recovers safely from errors", async () => {
      const user = userEvent.setup();
      let resolveOpt;
      const optPromise = new Promise((resolve) => {
        resolveOpt = resolve;
      });
      let failNext = false;

      const fetchSpy = mockDiagnosticsFetch({
        onPost: (target) => {
          if (target.endsWith("/learning/optimize")) {
            if (failNext) {
              return Promise.resolve(
                jsonResponse({ detail: "Optimization service busy" }, 503)
              );
            }
            return optPromise;
          }
          throw new Error(`Unexpected POST: ${target}`);
        },
      });

      render(<Evaluation userId="demo_user" />);

      const optBtn = await screen.findByRole("button", {
        name: "Run Optimization & Validation",
      });
      await waitFor(() => expect(optBtn).toBeEnabled());

      await user.click(optBtn);

      expect(optBtn).toBeDisabled();
      expect(optBtn).toHaveTextContent("Validating...");

      resolveOpt(
        jsonResponse({
          success: true,
          proposal: SAMPLE_LEARNING_HISTORY.proposals[0],
          message: "Optimization cycle complete.",
        })
      );

      expect(
        await screen.findByText("Optimization cycle complete.")
      ).toBeInTheDocument();

      const optCall = fetchSpy.mock.calls.find(
        ([u, opts]) =>
          String(u).endsWith("/learning/optimize") && opts?.method === "POST"
      );
      expect(optCall).toBeDefined();
      expect(JSON.parse(optCall[1].body)).toEqual({ limit: 10 });

      failNext = true;
      await waitFor(() => expect(optBtn).toBeEnabled());
      await user.click(optBtn);

      expect(
        await screen.findByText("Optimization service busy")
      ).toBeInTheDocument();
      expect(optBtn).toBeEnabled();
    });
  });

  describe("E. Scenario Explorer", () => {
    it("filters scenarios by search query and filter buttons, and toggles expand/collapse all with accessible states", async () => {
      const user = userEvent.setup();
      mockDiagnosticsFetch();

      render(<Evaluation userId="demo_user" />);

      expect(await screen.findByText("memory_scope_01")).toBeInTheDocument();
      expect(screen.getByText("memory_scope_02")).toBeInTheDocument();

      // Category/status filter pills
      const baselineFailedBtn = screen.getByRole("button", {
        name: "Baseline Failed (7)",
      });
      await user.click(baselineFailedBtn);
      expect(baselineFailedBtn).toHaveAttribute("aria-pressed", "true");
      expect(screen.queryByText("memory_scope_01")).not.toBeInTheDocument();
      expect(screen.getByText("memory_scope_02")).toBeInTheDocument();

      const contextualFailedBtn = screen.getByRole("button", {
        name: "Contextual Failed (0)",
      });
      await user.click(contextualFailedBtn);
      expect(
        screen.getByText("No benchmark scenarios match your filter or search.")
      ).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Reset Filters" }));
      expect(screen.getByText("memory_scope_01")).toBeInTheDocument();

      // Search filtering
      const searchInput = screen.getByLabelText("Search benchmark scenarios");
      await user.type(searchInput, "Codeforces");
      expect(screen.getByText("memory_retrieval_01")).toBeInTheDocument();
      expect(screen.queryByText("memory_scope_01")).not.toBeInTheDocument();

      // Single scenario expand accessibility
      const scenarioBtn = screen
        .getByText("memory_retrieval_01")
        .closest("button");
      expect(scenarioBtn).toHaveAttribute("aria-expanded", "false");
      await user.click(scenarioBtn);
      expect(scenarioBtn).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByText("User Test Query:")).toBeInTheDocument();

      // Expand All / Collapse All
      await user.click(
        screen.getByRole("button", { name: "Clear scenario search" })
      );
      const expandAllBtn = screen.getByRole("button", { name: "Expand All" });
      expect(expandAllBtn).toHaveAttribute("aria-pressed", "false");

      await user.click(expandAllBtn);
      const collapseAllBtn = screen.getByRole("button", {
        name: "Collapse All",
      });
      expect(collapseAllBtn).toHaveAttribute("aria-pressed", "true");
      expect(
        screen.getByText("memory_scope_01").closest("button")
      ).toHaveAttribute("aria-expanded", "true");

      await user.click(collapseAllBtn);
      expect(
        screen.getByRole("button", { name: "Expand All" })
      ).toHaveAttribute("aria-pressed", "false");
      expect(
        screen.getByText("memory_scope_01").closest("button")
      ).toHaveAttribute("aria-expanded", "false");
    });
  });

  describe("F. Live LLM held-out controls, modes, missing metrics, and retry", () => {
    it("defaults to offline deterministic rubric, toggles to Live LLM mode when Gemini is configured, prevents duplicate submits, and renders live results", async () => {
      const user = userEvent.setup();
      let resolveLiveEval;
      let heldOutPosts = 0;

      const fetchSpy = mockDiagnosticsFetch({
        healthRes: () =>
          jsonResponse({
            status: "healthy",
            database: "connected",
            gemini_configured: true,
          }),
        onPost: (target) => {
          if (target.endsWith("/evaluation/held-out")) {
            heldOutPosts += 1;
            return new Promise((resolve) => {
              resolveLiveEval = resolve;
            });
          }
          throw new Error(`Unexpected POST: ${target}`);
        },
      });

      render(<Evaluation userId="demo_user" />);

      const liveToggle = await screen.findByRole("button", {
        name: /Live Gemini \+ LLM Judge/i,
      });
      await waitFor(() => expect(liveToggle).toBeEnabled());

      // Safe default: Off (deterministic rubric)
      expect(liveToggle).toHaveAttribute("aria-pressed", "false");
      expect(liveToggle).toHaveTextContent("Live Gemini + LLM Judge: Off");
      expect(
        screen.getByText(/Offline deterministic rubric \(use_llm_judge: false\)/i)
      ).toBeInTheDocument();

      // Toggle Live LLM ON
      await user.click(liveToggle);
      expect(liveToggle).toHaveAttribute("aria-pressed", "true");
      expect(liveToggle).toHaveTextContent("Live Gemini + LLM Judge: On");
      expect(
        screen.getByText(/Live mode active \(use_live_llm: true, use_llm_judge: true\)/i)
      ).toBeInTheDocument();

      const runBtn = screen.getByRole("button", {
        name: "Run Held-Out Suite (60)",
      });
      await user.click(runBtn);
      // Repeated click while pending is prevented
      await user.click(runBtn);

      expect(heldOutPosts).toBe(1);
      expect(runBtn).toBeDisabled();
      expect(liveToggle).toBeDisabled();
      expect(runBtn).toHaveTextContent("Running Live LLM Eval...");

      const postCall = fetchSpy.mock.calls.find(
        ([u, opts]) =>
          String(u).endsWith("/evaluation/held-out") && opts?.method === "POST"
      );
      expect(JSON.parse(postCall[1].body)).toEqual({
        use_live_llm: true,
        use_llm_judge: true,
      });

      resolveLiveEval(
        jsonResponse({
          total_cases: 60,
          mode: "live_llm_judge",
          evaluator_model: "gemini-2.5-flash",
          active_guidance_count: 2,
          regression_rate: 1.67,
          baseline_score: 71.25,
          after_learning_score: 90.5,
          improvement: 19.25,
          regressions: ["held_out_19"],
          criteria_comparison: [
            {
              metric: "query_relevance",
              baseline: 70.0,
              after_learning: 91.5,
              difference: 21.5,
            },
          ],
          category_breakdown: {
            coding_style: {
              count: 12,
              baseline: 68.0,
              after_learning: 89.5,
              difference: 21.5,
            },
          },
        })
      );

      expect(
        await screen.findByText(/Live Held-Out Suite Results \(60 Scenarios\)/i)
      ).toBeInTheDocument();
      expect(screen.getByTestId("held-out-mode-badge")).toHaveTextContent(
        "Live LLM Judge"
      );
      expect(screen.getByText("gemini-2.5-flash")).toBeInTheDocument();
      expect(screen.getByText("1.67%")).toBeInTheDocument();
      expect(screen.getByText("90.5%")).toBeInTheDocument();
      expect(screen.getByText(/\+19\.25 pp/)).toBeInTheDocument();
      expect(screen.getByText("Category Breakdown")).toBeInTheDocument();
      expect(screen.getByText(/coding style/i)).toBeInTheDocument();
      expect(
        screen.getByText(/Regressed scenarios: held_out_19/i)
      ).toBeInTheDocument();

      // Static offline benchmark badge & summary remain distinctly preserved
      expect(screen.getByText("Static Benchmark Data")).toBeInTheDocument();
      expect(runBtn).toBeEnabled();
      expect(liveToggle).toBeEnabled();
    });

    it("marks Live LLM mode unavailable when backend /health reports gemini_configured: false while keeping deterministic mode working", async () => {
      const user = userEvent.setup();
      mockDiagnosticsFetch({
        healthRes: () =>
          jsonResponse({
            status: "healthy",
            database: "connected",
            gemini_configured: false,
          }),
        onPost: (target, opts) => {
          if (target.endsWith("/evaluation/held-out")) {
            expect(JSON.parse(opts.body)).toEqual({ use_llm_judge: false });
            return Promise.resolve(jsonResponse(SAMPLE_HELD_OUT));
          }
          throw new Error(`Unexpected POST: ${target}`);
        },
      });

      render(<Evaluation userId="demo_user" />);

      const liveToggle = await screen.findByRole("button", {
        name: /Live Gemini \+ LLM Judge/i,
      });
      await waitFor(() => expect(liveToggle).toHaveAttribute("aria-pressed", "false"));
      expect(liveToggle).toBeDisabled();
      expect(
        screen.getByText(/Live LLM & LLM Judge unavailable/i)
      ).toBeInTheDocument();

      const runBtn = screen.getByRole("button", {
        name: "Run Held-Out Suite (60)",
      });
      await waitFor(() => expect(runBtn).toBeEnabled());
      await user.click(runBtn);

      expect(await screen.findByTestId("held-out-mode-badge")).toHaveTextContent(
        "Offline Deterministic Rubric"
      );
    });

    it("handles missing held-out metrics with placeholders without showing misleading zeros", async () => {
      const user = userEvent.setup();
      mockDiagnosticsFetch({
        onPost: (target) => {
          if (target.endsWith("/evaluation/held-out")) {
            return Promise.resolve(
              jsonResponse({
                total_cases: null,
                mode: "none",
                evaluator_model: null,
                active_guidance_count: undefined,
                regression_rate: null,
                baseline_score: null,
                after_learning_score: undefined,
                improvement: null,
                criteria_comparison: [],
              })
            );
          }
          throw new Error(`Unexpected POST: ${target}`);
        },
      });

      render(<Evaluation userId="demo_user" />);

      const runBtn = await screen.findByRole("button", {
        name: "Run Held-Out Suite (60)",
      });
      await waitFor(() => expect(runBtn).toBeEnabled());
      await user.click(runBtn);

      const resultsCard = await screen.findByTestId("held-out-results-card");
      expect(resultsCard).toHaveTextContent(/Live Held-Out Suite Results \(— Scenarios\)/);
      expect(resultsCard).toHaveTextContent(/Evaluator: —/);
      expect(resultsCard).toHaveTextContent(/Active Guidelines: —/);
      expect(resultsCard).toHaveTextContent(/Regression Rate: —/);
      expect(resultsCard).toHaveTextContent(/Baseline — → After — \(—\)/);
      expect(resultsCard).not.toHaveTextContent("0.0%");
      expect(resultsCard).not.toHaveTextContent("undefined");
      expect(
        within(resultsCard).getByText(
          "No per-criterion comparison breakdown returned for this run."
        )
      ).toBeInTheDocument();
    });

    it("recovers from held-out evaluation errors via Retry button", async () => {
      const user = userEvent.setup();
      let calls = 0;

      mockDiagnosticsFetch({
        onPost: (target) => {
          if (target.endsWith("/evaluation/held-out")) {
            calls += 1;
            if (calls === 1) {
              return Promise.resolve(
                jsonResponse({ detail: "Temporary evaluation quota limit" }, 429)
              );
            }
            return Promise.resolve(jsonResponse(SAMPLE_HELD_OUT));
          }
          throw new Error(`Unexpected POST: ${target}`);
        },
      });

      render(<Evaluation userId="demo_user" />);

      const runBtn = await screen.findByRole("button", {
        name: "Run Held-Out Suite (60)",
      });
      await waitFor(() => expect(runBtn).toBeEnabled());
      await user.click(runBtn);

      const alertBanner = await screen.findByRole("alert");
      expect(alertBanner).toHaveTextContent("Temporary evaluation quota limit");

      await user.click(
        within(alertBanner).getByRole("button", {
          name: "Retry Held-Out Evaluation",
        })
      );

      expect(
        await screen.findByTestId("held-out-mode-badge")
      ).toHaveTextContent("Offline Deterministic Rubric");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(calls).toBe(2);
    });
  });
});
