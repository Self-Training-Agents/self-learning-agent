import { useState, useEffect, useRef } from "react";
import benchmarkData from "../../evaluations/baseline_vs_contextual_results.json";
import {
  API_BASE_URL,
  API_ENDPOINTS,
  apiFetch,
  buildApiHeaders,
  notifyAuthRequired,
  parseApiError,
} from "./api";

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function formatScoreNumber(value, minDecimals = 1) {
  if (Number(value.toFixed(minDecimals)) === value) {
    return value.toFixed(minDecimals);
  }
  return String(Math.round(value * 100) / 100);
}

function formatMetricPercent(value, decimals = 1) {
  return isFiniteNumber(value) ? `${formatScoreNumber(value, decimals)}%` : "—";
}

function formatSignedDelta(value, unit = "", decimals = 1) {
  if (!isFiniteNumber(value)) return "—";
  const prefix = value >= 0 ? "+" : "";
  return `${prefix}${formatScoreNumber(value, decimals)}${unit}`;
}

function getHeldOutModeDisplay(mode) {
  if (mode === "live_llm_judge") {
    return {
      label: "Live LLM Judge",
      badgeClass:
        "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
      description: "Live Gemini response generation and LLM-as-a-judge scoring",
    };
  }
  if (mode === "deterministic_rubric") {
    return {
      label: "Offline Deterministic Rubric",
      badgeClass:
        "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
      description: "Local rule-based scoring without live Gemini API calls",
    };
  }
  return {
    label: mode || "Mode Unknown",
    badgeClass: "bg-slate-700/60 text-slate-300 border-slate-600",
    description: "Evaluation mode metadata unavailable",
  };
}

function isRetrievalSuccessful(retrievedList, expectedMemory) {
  if (expectedMemory === null || expectedMemory === undefined) {
    return !retrievedList || retrievedList.length === 0;
  }
  return (
    Array.isArray(retrievedList) &&
    retrievedList.some((m) => m && m.content === expectedMemory)
  );
}

function Evaluation({ userId = "demo_user" }) {
  // ─── Benchmark Metrics ───────────────────────────────────────────────────
  const metrics = benchmarkData?.metrics || {};
  const scenarios = benchmarkData?.results || [];

  const totalScenarios = metrics.total_scenarios ?? scenarios.length;
  const baselineAccuracy = metrics.baseline_success_rate ?? 0;
  const contextualAccuracy = metrics.contextual_success_rate ?? 0;
  const improvementPoints = (contextualAccuracy - baselineAccuracy).toFixed(2);

  // Dynamic scenario counts for filter pills derived from benchmark data
  const baselinePassedCount = scenarios.filter((s) =>
    isRetrievalSuccessful(s.baseline, s.expected_memory)
  ).length;
  const baselineFailedCount = scenarios.length - baselinePassedCount;
  const contextualPassedCount = scenarios.filter((s) =>
    isRetrievalSuccessful(s.contextual, s.expected_memory)
  ).length;
  const contextualFailedCount = scenarios.length - contextualPassedCount;

  // ─── Scenario Explorer State ─────────────────────────────────────────────
  const [activeFilter, setActiveFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedIds, setExpandedIds] = useState(new Set());

  const toggleExpand = (id) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // ─── Live Diagnostics & Learning Validation State ────────────────────────
  const [prevUserId, setPrevUserId] = useState(userId);
  const [diagnostics, setDiagnostics] = useState({
    backend: "checking",
    memoryApi: "checking",
    memoryCount: null,
    geminiConfigured: null,
    error: null,
  });
  const [learningEval, setLearningEval] = useState(null);
  const [learningEvalLoading, setLearningEvalLoading] = useState(true);
  const [learningEvalError, setLearningEvalError] = useState(null);
  const [retrievalEval, setRetrievalEval] = useState(null);
  const [retrievalEvalError, setRetrievalEvalError] = useState(null);
  const [useLiveHeldOut, setUseLiveHeldOut] = useState(false);
  const [heldOutEval, setHeldOutEval] = useState(null);
  const [heldOutLoading, setHeldOutLoading] = useState(false);
  const [heldOutError, setHeldOutError] = useState(null);
  const [optimizing, setOptimizing] = useState(false);
  const [optimizeStatusMsg, setOptimizeStatusMsg] = useState(null);
  const [loadingDiag, setLoadingDiag] = useState(false);
  const [diagTrigger, setDiagTrigger] = useState(0);

  const isMountedRef = useRef(true);
  const heldOutLoadingRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  if (userId !== prevUserId) {
    setPrevUserId(userId);
    setDiagnostics({
      backend: "checking",
      memoryApi: "checking",
      memoryCount: null,
      geminiConfigured: null,
      error: null,
    });
    setLoadingDiag(true);
    setLearningEvalLoading(true);
  }

  useEffect(() => {
    let ignore = false;

    async function checkDiagnostics() {
      let backendOnline = false;
      let geminiConfigured = null;
      let healthFailureDetail = null;
      let memoryOk = false;
      let memoryCount = null;
      let errMessage = null;
      let learningData = null;
      let learnErr = null;
      let retrievalData = null;
      let retrievalErr = null;

      try {
        const healthRes = await fetch(API_ENDPOINTS.health());
        if (healthRes.ok) {
          backendOnline = true;
          try {
            const healthData = await healthRes.json();
            if (typeof healthData?.gemini_configured === "boolean") {
              geminiConfigured = healthData.gemini_configured;
            }
            if (healthData?.auth_required) {
              notifyAuthRequired(true);
            }
          } catch {
            // Legacy/minimal health payload without JSON body still marks backend online
          }
        } else {
          healthFailureDetail = await parseApiError(
            healthRes,
            `Backend health check failed with status HTTP ${healthRes.status}.`
          );
        }
      } catch {
        backendOnline = false;
      }

      if (backendOnline) {
        const [memResult, learnResult, retResult] = await Promise.allSettled([
          apiFetch(API_ENDPOINTS.memories(userId), {
            headers: buildApiHeaders(),
          }),
          apiFetch(API_ENDPOINTS.learningHistory(), {
            headers: buildApiHeaders(),
          }),
          apiFetch(API_ENDPOINTS.evaluationRetrieval(), {
            headers: buildApiHeaders(),
          }),
        ]);

        if (memResult.status === "fulfilled" && memResult.value.ok) {
          memoryOk = true;
          try {
            const memData = await memResult.value.json();
            memoryCount = Array.isArray(memData.memories)
              ? memData.memories.length
              : memData.count || 0;
          } catch {
            memoryOk = false;
            errMessage = "Failed to parse memories response.";
          }
        } else if (memResult.status === "fulfilled") {
          memoryOk = false;
          errMessage = await parseApiError(
            memResult.value,
            `Memory API returned status HTTP ${memResult.value.status}`
          );
        } else {
          memoryOk = false;
          errMessage = "Failed to query memories endpoint.";
        }

        if (learnResult.status === "fulfilled" && learnResult.value.ok) {
          try {
            learningData = await learnResult.value.json();
          } catch {
            learnErr = "Failed to parse learning validation data.";
          }
        } else if (learnResult.status === "fulfilled") {
          learnErr = await parseApiError(
            learnResult.value,
            "Failed to load learning validation history."
          );
        } else {
          learnErr = "Failed to load learning validation history.";
        }

        if (retResult.status === "fulfilled" && retResult.value.ok) {
          try {
            retrievalData = await retResult.value.json();
          } catch {
            retrievalErr = "Failed to parse live retrieval IR metrics.";
          }
        } else if (retResult.status === "fulfilled") {
          retrievalErr = await parseApiError(
            retResult.value,
            "Failed to load live retrieval IR metrics."
          );
        } else {
          retrievalErr = "Failed to load live retrieval IR metrics.";
        }
      } else {
        errMessage =
          healthFailureDetail ||
          `Cannot connect to backend at ${API_BASE_URL}. Server is currently offline.`;
        learnErr = healthFailureDetail
          ? "Learning validation unavailable while backend health check is failing."
          : "Learning validation unavailable while backend is offline.";
        retrievalErr = healthFailureDetail
          ? "Live retrieval IR metrics unavailable while backend health check is failing."
          : "Live retrieval IR metrics unavailable while backend is offline.";
      }

      if (!ignore) {
        setDiagnostics({
          backend: backendOnline ? "online" : "offline",
          memoryApi: memoryOk ? "available" : "unavailable",
          memoryCount,
          geminiConfigured,
          error: errMessage,
        });
        if (geminiConfigured === false) {
          setUseLiveHeldOut(false);
        }
        setLearningEval(learningData);
        setLearningEvalError(learnErr);
        setRetrievalEval(retrievalData);
        setRetrievalEvalError(retrievalErr);
        setLearningEvalLoading(false);
        setLoadingDiag(false);
      }
    }

    checkDiagnostics();

    return () => {
      ignore = true;
    };
  }, [userId, diagTrigger]);

  const handleRefreshDiag = () => {
    setLoadingDiag(true);
    setLearningEvalLoading(true);
    setDiagTrigger((t) => t + 1);
  };

  const handleTriggerOptimization = async () => {
    setOptimizing(true);
    setOptimizeStatusMsg(null);
    setLearningEvalError(null);
    try {
      const res = await apiFetch(API_ENDPOINTS.learningOptimize(), {
        method: "POST",
        headers: buildApiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ limit: 10 }),
      });
      if (!res.ok) {
        throw new Error(
          await parseApiError(res, `Optimization failed (${res.status})`)
        );
      }
      const data = await res.json();
      setOptimizeStatusMsg(data.message || "Optimization cycle complete.");
      setDiagTrigger((t) => t + 1);
    } catch (err) {
      setLearningEvalError(err.message || "Failed to execute learning optimization.");
    } finally {
      setOptimizing(false);
    }
  };

  const handleRunHeldOutEvaluation = async () => {
    if (heldOutLoadingRef.current || heldOutLoading || diagnostics.backend !== "online") {
      return;
    }
    heldOutLoadingRef.current = true;
    const effectiveLiveLlm =
      diagnostics.geminiConfigured === false ? false : useLiveHeldOut;
    const payload = effectiveLiveLlm
      ? { use_live_llm: true, use_llm_judge: true }
      : { use_llm_judge: false };

    setHeldOutLoading(true);
    setHeldOutError(null);
    try {
      const res = await apiFetch(API_ENDPOINTS.evaluationHeldOut(), {
        method: "POST",
        headers: buildApiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        throw new Error(
          await parseApiError(res, `Held-out evaluation failed (${res.status})`)
        );
      }
      const data = await res.json();
      if (isMountedRef.current) {
        setHeldOutEval(data);
      }
    } catch (err) {
      if (isMountedRef.current) {
        setHeldOutError(
          err.message || "Failed to execute held-out evaluation suite."
        );
      }
    } finally {
      heldOutLoadingRef.current = false;
      if (isMountedRef.current) {
        setHeldOutLoading(false);
      }
    }
  };

  // ─── Filter & Search Logic ────────────────────────────────────────────────
  const filteredScenarios = scenarios.filter((s) => {
    const baselinePassed = isRetrievalSuccessful(s.baseline, s.expected_memory);
    const contextualPassed = isRetrievalSuccessful(
      s.contextual,
      s.expected_memory
    );

    if (activeFilter === "baseline_passed" && !baselinePassed) return false;
    if (activeFilter === "baseline_failed" && baselinePassed) return false;
    if (activeFilter === "contextual_passed" && !contextualPassed) return false;
    if (activeFilter === "contextual_failed" && contextualPassed) return false;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      const idMatch = (s.id || "").toLowerCase().includes(q);
      const descMatch = (s.description || "").toLowerCase().includes(q);
      const queryMatch = (s.query || "").toLowerCase().includes(q);
      return idMatch || descMatch || queryMatch;
    }

    return true;
  });

  const allFilteredExpanded =
    filteredScenarios.length > 0 &&
    filteredScenarios.every((s) => expandedIds.has(s.id));

  const toggleAll = () => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredExpanded) {
        filteredScenarios.forEach((s) => next.delete(s.id));
      } else {
        filteredScenarios.forEach((s) => next.add(s.id));
      }
      return next;
    });
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6 sm:space-y-8">
      {/* Page Header */}
      <div>
        <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold mb-1.5 sm:mb-2">
          Agent Evaluation &amp; Benchmarks
        </h1>
        <p className="text-slate-400 text-sm sm:text-base">
          Analyze retrieval benchmark results and monitor live backend health.
        </p>
      </div>

      {/* ─── 1. Offline Benchmark Summary ─────────────────────────────────── */}
      <section className="space-y-4">
        <div>
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <h2 className="text-xl sm:text-2xl font-bold text-slate-100">
              Offline Benchmark — Contextual Memory Retrieval
            </h2>
            <span className="text-xs px-2.5 py-0.5 rounded-full font-medium bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
              Static Benchmark Data
            </span>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-lg p-3 text-xs sm:text-sm text-slate-400 flex items-center gap-2">
            <svg
              className="w-4 h-4 text-indigo-400 shrink-0"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
            <span>
              These results represent a previously executed offline benchmark,
              not live model accuracy.
            </span>
          </div>
        </div>

        {/* Benchmark Metric Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
            <p className="text-slate-400 text-sm font-medium">Total Scenarios</p>
            <h3 className="text-3xl font-bold mt-2 text-white">
              {totalScenarios}
            </h3>
            <p className="text-xs text-slate-500 mt-1">Predefined test cases</p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
            <p className="text-slate-400 text-sm font-medium">
              Baseline Retrieval Accuracy
            </p>
            <h3 className="text-3xl font-bold mt-2 text-rose-400">
              {baselineAccuracy}%
            </h3>
            <p className="text-xs text-slate-500 mt-1">Standard keyword search</p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
            <p className="text-slate-400 text-sm font-medium">
              Contextual Retrieval Accuracy
            </p>
            <h3 className="text-3xl font-bold mt-2 text-emerald-400">
              {contextualAccuracy}%
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              Semantic contextual memory
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
            <p className="text-slate-400 text-sm font-medium">
              Accuracy Improvement
            </p>
            <h3 className="text-3xl font-bold mt-2 text-teal-400">
              +{improvementPoints} pp
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              Percentage points increase
            </p>
          </div>
        </div>

        {/* Live Retrieval IR Metrics (from GET /evaluation/retrieval) */}
        {retrievalEval?.metrics ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm sm:text-base font-semibold text-slate-100">
                  Live Retrieval IR Metrics (Top-{retrievalEval.metrics.contextual_ir?.k ?? 3})
                </h3>
                <span className="text-[11px] px-2 py-0.5 rounded-full font-medium bg-teal-500/15 text-teal-300 border border-teal-500/30">
                  Live Backend Evaluation · Deterministic Retrieval (No LLM)
                </span>
              </div>
              <span className="text-xs text-slate-400 font-mono">
                Success: {formatMetricPercent(retrievalEval.metrics.baseline_success_rate, 2)} base →{" "}
                <span className="text-emerald-400 font-semibold">
                  {formatMetricPercent(retrievalEval.metrics.contextual_success_rate, 2)} contextual
                </span>
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              {[
                {
                  label: "Precision@3",
                  base: retrievalEval.metrics.baseline_ir?.precision_at_k,
                  ctx: retrievalEval.metrics.contextual_ir?.precision_at_k,
                },
                {
                  label: "Recall@3",
                  base: retrievalEval.metrics.baseline_ir?.recall_at_k,
                  ctx: retrievalEval.metrics.contextual_ir?.recall_at_k,
                },
                {
                  label: "MRR",
                  base: retrievalEval.metrics.baseline_ir?.mrr,
                  ctx: retrievalEval.metrics.contextual_ir?.mrr,
                },
                {
                  label: "Hit Rate",
                  base: retrievalEval.metrics.baseline_ir?.hit_rate,
                  ctx: retrievalEval.metrics.contextual_ir?.hit_rate,
                },
              ].map((m) => (
                <div
                  key={m.label}
                  className="rounded-lg bg-slate-800/60 border border-slate-700/60 p-3"
                >
                  <p className="text-slate-400 font-medium">{m.label}</p>
                  <p className="text-base font-bold text-teal-400 mt-1">
                    {typeof m.ctx === "number" ? m.ctx.toFixed(3) : "—"}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Baseline: {typeof m.base === "number" ? m.base.toFixed(3) : "—"}
                  </p>
                </div>
              ))}
            </div>
          </div>
        ) : retrievalEvalError ? (
          <p className="text-xs text-slate-500">{retrievalEvalError}</p>
        ) : null}
      </section>

      {/* ─── 2. Interactive Benchmark Scenario Explorer ─────────────────────── */}
      <section className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold">
              Benchmark Scenario Explorer
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Compare individual baseline vs. contextual retrieval results
              across scenarios.
            </p>
          </div>

          <button
            type="button"
            onClick={toggleAll}
            aria-pressed={allFilteredExpanded}
            className="text-xs text-teal-400 hover:text-teal-300 font-medium px-3 py-1.5 rounded-lg bg-teal-500/10 border border-teal-500/20 transition-colors self-start md:self-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
          >
            {allFilteredExpanded ? "Collapse All" : "Expand All"}
          </button>
        </div>

        {/* Search and Filters */}
        <div className="flex flex-col lg:flex-row lg:items-center gap-3 pt-1">
          <div className="relative flex-1">
            <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500">
              <svg
                className="w-4 h-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                />
              </svg>
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by ID, query, or description..."
              aria-label="Search benchmark scenarios"
              className={`w-full bg-slate-800 border border-slate-700 rounded-lg pl-10 py-2 text-sm text-white placeholder-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:border-transparent transition-colors ${
                searchQuery ? "pr-14" : "pr-4"
              }`}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear scenario search"
                className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-white text-xs rounded-r-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
              >
                Clear
              </button>
            )}
          </div>

          {/* Filter Pills */}
          <div className="flex flex-wrap gap-1.5">
            {[
              { id: "all", label: `All (${scenarios.length})` },
              {
                id: "baseline_passed",
                label: `Baseline Passed (${baselinePassedCount})`,
              },
              {
                id: "baseline_failed",
                label: `Baseline Failed (${baselineFailedCount})`,
              },
              {
                id: "contextual_passed",
                label: `Contextual Passed (${contextualPassedCount})`,
              },
              {
                id: "contextual_failed",
                label: `Contextual Failed (${contextualFailedCount})`,
              },
            ].map((f) => {
              const isActive = activeFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setActiveFilter(f.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900 ${
                    isActive
                      ? "bg-teal-600 text-white border-teal-500 shadow-sm"
                      : "bg-slate-800 text-slate-400 border-slate-700 hover:text-white hover:bg-slate-700/60"
                  }`}
                >
                  {f.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Scenarios List */}
        {filteredScenarios.length === 0 ? (
          <div className="rounded-lg bg-slate-800/40 border border-slate-700/60 p-8 text-center my-4">
            <p className="text-slate-400 font-medium">
              No benchmark scenarios match your filter or search.
            </p>
            <button
              type="button"
              onClick={() => {
                setActiveFilter("all");
                setSearchQuery("");
              }}
              className="mt-3 text-xs font-semibold text-teal-400 hover:text-teal-300 px-3 py-1.5 rounded-lg bg-teal-500/10 border border-teal-500/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredScenarios.map((s) => {
              const baselinePassed = isRetrievalSuccessful(
                s.baseline,
                s.expected_memory
              );
              const contextualPassed = isRetrievalSuccessful(
                s.contextual,
                s.expected_memory
              );
              const isExpanded = expandedIds.has(s.id);

              return (
                <div
                  key={s.id}
                  className="rounded-xl bg-slate-800/80 border border-slate-700/60 overflow-hidden transition-all shadow-sm"
                >
                  {/* Scenario Summary Header */}
                  <button
                    type="button"
                    onClick={() => toggleExpand(s.id)}
                    aria-expanded={isExpanded}
                    aria-controls={`scenario-details-${s.id}`}
                    className="w-full text-left p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-slate-700/40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-500"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-teal-400 shrink-0">
                          {s.id}
                        </span>
                        <h3 className="font-semibold text-sm sm:text-base text-slate-100 break-words">
                          {s.description}
                        </h3>
                      </div>
                      <p className="text-xs text-slate-400 line-clamp-1 italic break-words">
                        &quot;{s.query}&quot;
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto shrink-0">
                      {/* Baseline Status Badge */}
                      <span
                        className={`text-xs px-2.5 py-0.5 rounded-full font-medium border flex items-center gap-1 ${
                          baselinePassed
                            ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                            : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                        }`}
                      >
                        Baseline: {baselinePassed ? "Passed" : "Failed"}
                      </span>

                      {/* Contextual Status Badge */}
                      <span
                        className={`text-xs px-2.5 py-0.5 rounded-full font-medium border flex items-center gap-1 ${
                          contextualPassed
                            ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                            : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                        }`}
                      >
                        Contextual: {contextualPassed ? "Passed" : "Failed"}
                      </span>

                      <svg
                        className={`w-4 h-4 text-slate-400 transition-transform ${
                          isExpanded ? "rotate-180" : ""
                        }`}
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        aria-hidden="true"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="2"
                          d="M19 9l-7 7-7-7"
                        />
                      </svg>
                    </div>
                  </button>

                  {/* Expanded Scenario Details */}
                  {isExpanded && (
                    <div
                      id={`scenario-details-${s.id}`}
                      className="p-4 sm:p-5 pt-0 border-t border-slate-700/50 space-y-4 text-xs sm:text-sm bg-slate-900/40"
                    >
                      {/* Query & Expected Memory */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3">
                        <div className="bg-slate-900/60 p-3 rounded-lg border border-slate-800">
                          <p className="text-slate-400 font-semibold mb-1">
                            User Test Query:
                          </p>
                          <p className="text-slate-200">{s.query}</p>
                        </div>

                        <div className="bg-slate-900/60 p-3 rounded-lg border border-slate-800">
                          <p className="text-slate-400 font-semibold mb-1">
                            Expected Memory:
                          </p>
                          <p className="text-slate-200">
                            {s.expected_memory || (
                              <span className="italic text-slate-500">
                                None (Unrelated query should not match memory)
                              </span>
                            )}
                          </p>
                        </div>
                      </div>

                      {/* Side-by-Side Retrieval Results */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {/* Baseline Result Box */}
                        <div
                          className={`p-3 rounded-lg border ${
                            baselinePassed
                              ? "bg-slate-900/40 border-emerald-500/30"
                              : "bg-slate-900/40 border-rose-500/30"
                          }`}
                        >
                          <div className="flex items-center justify-between mb-2">
                            <span className="font-semibold text-slate-300">
                              Baseline Retrieval
                            </span>
                            <span
                              className={`text-[11px] px-2 py-0.5 rounded font-medium ${
                                baselinePassed
                                  ? "text-emerald-300 bg-emerald-500/20"
                                  : "text-rose-300 bg-rose-500/20"
                              }`}
                            >
                              {baselinePassed ? "Passed" : "Failed"}
                            </span>
                          </div>
                          {s.baseline && s.baseline.length > 0 ? (
                            <ul className="space-y-1 text-slate-300">
                              {s.baseline.map((m, i) => (
                                <li key={i} className="list-disc ml-4">
                                  {m.content}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-slate-500 italic">
                              No memories retrieved.
                            </p>
                          )}
                        </div>

                        {/* Contextual Result Box */}
                        <div
                          className={`p-3 rounded-lg border ${
                            contextualPassed
                              ? "bg-slate-900/40 border-emerald-500/30"
                              : "bg-slate-900/40 border-rose-500/30"
                          }`}
                        >
                          <div className="flex items-center justify-between mb-2">
                            <span className="font-semibold text-slate-300">
                              Contextual Retrieval
                            </span>
                            <span
                              className={`text-[11px] px-2 py-0.5 rounded font-medium ${
                                contextualPassed
                                  ? "text-emerald-300 bg-emerald-500/20"
                                  : "text-rose-300 bg-rose-500/20"
                              }`}
                            >
                              {contextualPassed ? "Passed" : "Failed"}
                            </span>
                          </div>
                          {s.contextual && s.contextual.length > 0 ? (
                            <ul className="space-y-1 text-slate-300">
                              {s.contextual.map((m, i) => (
                                <li key={i} className="list-disc ml-4">
                                  {m.content}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-slate-500 italic">
                              No memories retrieved.
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ─── 3. Feedback-Driven Learning Evaluation (Live API) ───────────── */}
      <section className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-semibold">
                Feedback-Driven Learning Validation
              </h2>
              <span className="text-xs px-2.5 py-0.5 rounded-full font-medium bg-teal-500/15 text-teal-300 border border-teal-500/30">
                Live Learning API
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Baseline vs. candidate rule validation, regression detection, and acceptance history from recorded user feedback.
            </p>
          </div>

          <div className="flex flex-wrap gap-2 self-start sm:self-auto shrink-0">
            <button
              type="button"
              onClick={handleTriggerOptimization}
              disabled={optimizing || learningEvalLoading}
              className="bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold px-4 py-2 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
            >
              {optimizing ? "Validating..." : "Run Optimization & Validation"}
            </button>
            <button
              type="button"
              onClick={handleRunHeldOutEvaluation}
              disabled={heldOutLoading || diagnostics.backend !== "online"}
              className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold px-4 py-2 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
            >
              {heldOutLoading
                ? useLiveHeldOut
                  ? "Running Live LLM Eval..."
                  : "Running 60 Cases..."
                : "Run Held-Out Suite (60)"}
            </button>
          </div>
        </div>

        {/* Held-Out Suite Execution Mode Controls */}
        <div className="rounded-lg bg-slate-800/50 border border-slate-700/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setUseLiveHeldOut((prev) => !prev)}
              disabled={
                heldOutLoading ||
                diagnostics.backend !== "online" ||
                diagnostics.geminiConfigured === false
              }
              aria-pressed={useLiveHeldOut}
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed ${
                useLiveHeldOut
                  ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/20"
                  : "bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-600 hover:text-white"
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  diagnostics.geminiConfigured === false || diagnostics.backend !== "online"
                    ? "bg-slate-500"
                    : useLiveHeldOut
                    ? "bg-emerald-400"
                    : "bg-indigo-400"
                }`}
                aria-hidden="true"
              />
              <span>
                Live Gemini + LLM Judge: {useLiveHeldOut ? "On" : "Off"}
              </span>
            </button>

            <span className="text-xs text-slate-400">
              {diagnostics.backend === "checking"
                ? "Checking backend Gemini availability..."
                : diagnostics.backend === "offline"
                ? "Backend offline — Held-Out and Live LLM evaluations unavailable."
                : diagnostics.geminiConfigured === false
                ? "Live LLM & LLM Judge unavailable (Gemini is not configured on backend); offline deterministic rubric remains available."
                : useLiveHeldOut
                ? "Live mode active (use_live_llm: true, use_llm_judge: true) — calls Gemini API and consumes quota."
                : "Offline deterministic rubric (use_llm_judge: false) — no Gemini API quota consumed."}
            </span>
          </div>
        </div>

        {heldOutError && (
          <div
            role="alert"
            className="rounded-lg bg-rose-950/30 border border-rose-800/40 px-3.5 py-2.5 text-xs text-rose-300 flex flex-wrap items-center justify-between gap-2"
          >
            <span>{heldOutError}</span>
            <button
              type="button"
              onClick={handleRunHeldOutEvaluation}
              disabled={heldOutLoading || diagnostics.backend !== "online"}
              className="px-2.5 py-1 rounded bg-rose-900/50 hover:bg-rose-900 border border-rose-700/60 text-rose-100 font-medium transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
            >
              Retry Held-Out Evaluation
            </button>
          </div>
        )}

        {heldOutEval && (() => {
          const modeInfo = getHeldOutModeDisplay(heldOutEval.mode);
          const criteriaRows = Array.isArray(heldOutEval.criteria_comparison)
            ? heldOutEval.criteria_comparison
            : [];
          const categoryEntries =
            heldOutEval.category_breakdown &&
            typeof heldOutEval.category_breakdown === "object"
              ? Object.entries(heldOutEval.category_breakdown)
              : [];
          const regressionList = Array.isArray(heldOutEval.regressions)
            ? heldOutEval.regressions
            : [];

          return (
            <div
              data-testid="held-out-results-card"
              className="rounded-xl bg-slate-800/60 border border-indigo-500/30 p-4 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm sm:text-base font-semibold text-white">
                      Live Held-Out Suite Results (
                      {isFiniteNumber(heldOutEval.total_cases)
                        ? heldOutEval.total_cases
                        : "—"}{" "}
                      Scenarios)
                    </h3>
                    <span
                      data-testid="held-out-mode-badge"
                      className={`text-[11px] px-2 py-0.5 rounded-full font-medium border ${modeInfo.badgeClass}`}
                      title={modeInfo.description}
                    >
                      {modeInfo.label}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-1">
                    Mode:{" "}
                    <span className="font-mono text-indigo-300">
                      {heldOutEval.mode || "—"}
                    </span>{" "}
                    · Evaluator:{" "}
                    <span className="font-mono text-slate-200">
                      {heldOutEval.evaluator_model || "—"}
                    </span>{" "}
                    · Active Guidelines:{" "}
                    {isFiniteNumber(heldOutEval.active_guidance_count)
                      ? heldOutEval.active_guidance_count
                      : "—"}{" "}
                    · Regression Rate:{" "}
                    <span className="font-semibold text-slate-200">
                      {formatMetricPercent(heldOutEval.regression_rate, 1)}
                    </span>
                  </p>
                </div>
                <div className="text-xs font-mono bg-slate-900/70 border border-slate-700 px-3 py-1.5 rounded-lg">
                  Baseline {formatMetricPercent(heldOutEval.baseline_score, 1)} → After{" "}
                  <span className="text-emerald-400 font-bold">
                    {formatMetricPercent(heldOutEval.after_learning_score, 1)}
                  </span>{" "}
                  ({formatSignedDelta(heldOutEval.improvement, " pp", 1)})
                </div>
              </div>

              {criteriaRows.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-700 text-slate-400">
                        <th className="py-1.5 pr-4 font-semibold">Criterion</th>
                        <th className="py-1.5 pr-4 font-semibold">Baseline</th>
                        <th className="py-1.5 pr-4 font-semibold">After Learning</th>
                        <th className="py-1.5 font-semibold">Difference</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {criteriaRows.map((row) => (
                        <tr key={row.metric}>
                          <td className="py-1.5 pr-4 text-slate-200 capitalize">
                            {(row.metric || "unknown").replace(/_/g, " ")}
                          </td>
                          <td className="py-1.5 pr-4 font-mono text-slate-400">
                            {isFiniteNumber(row.baseline) ? row.baseline : "—"}
                          </td>
                          <td className="py-1.5 pr-4 font-mono text-teal-300 font-semibold">
                            {isFiniteNumber(row.after_learning)
                              ? row.after_learning
                              : "—"}
                          </td>
                          <td
                            className={`py-1.5 font-mono font-semibold ${
                              isFiniteNumber(row.difference) && row.difference > 0
                                ? "text-emerald-400"
                                : isFiniteNumber(row.difference) && row.difference < 0
                                ? "text-rose-400"
                                : "text-slate-400"
                            }`}
                          >
                            {formatSignedDelta(row.difference, "", 1)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-xs text-slate-400 italic">
                  No per-criterion comparison breakdown returned for this run.
                </p>
              )}

              {categoryEntries.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-slate-700/60">
                  <h4 className="text-xs font-semibold text-slate-300">
                    Category Breakdown
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
                    {categoryEntries.map(([category, stats]) => (
                      <div
                        key={category}
                        className="rounded-lg bg-slate-900/60 border border-slate-700/60 p-2.5 flex items-center justify-between gap-2"
                      >
                        <div>
                          <p className="font-medium text-slate-200 capitalize">
                            {category.replace(/_/g, " ")}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {isFiniteNumber(stats?.count) ? `${stats.count} cases` : "—"}
                          </p>
                        </div>
                        <div className="text-right font-mono">
                          <p className="text-slate-200">
                            {formatMetricPercent(stats?.baseline, 1)} →{" "}
                            <span className="text-teal-300 font-semibold">
                              {formatMetricPercent(stats?.after_learning, 1)}
                            </span>
                          </p>
                          <p className="text-[11px] text-slate-400">
                            {formatSignedDelta(stats?.difference, " pp", 1)}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {regressionList.length > 0 && (
                <p className="text-xs text-amber-300">
                  Regressed scenarios: {regressionList.join(", ")}
                </p>
              )}
            </div>
          );
        })()}

        {optimizeStatusMsg && (
          <div className="rounded-lg bg-teal-950/30 border border-teal-500/30 px-3.5 py-2.5 text-xs text-teal-200">
            {optimizeStatusMsg}
          </div>
        )}

        {learningEvalError ? (
          <div className="rounded-lg bg-slate-800/40 border border-slate-700/60 p-4 text-xs text-slate-400">
            <p className="font-medium text-slate-300">{learningEvalError}</p>
          </div>
        ) : learningEvalLoading ? (
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 animate-pulse">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-24 rounded-lg bg-slate-800/60" />
            ))}
          </div>
        ) : (() => {
          const stats = learningEval?.statistics || {};
          const proposals = Array.isArray(learningEval?.proposals)
            ? [...learningEval.proposals].reverse()
            : [];
          const latestProposal = proposals[0] || null;
          const latestVal = latestProposal?.validation_results || {};
          const totalRegressions = proposals.reduce(
            (sum, p) => sum + ((p.validation_results?.regressions || []).length),
            0
          );

          return (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-lg bg-slate-800/70 border border-slate-700/60 p-4">
                  <p className="text-xs text-slate-400 font-medium">Latest Baseline Score</p>
                  <p className="text-2xl font-bold mt-1.5 text-slate-100">
                    {latestProposal ? `${latestVal.baseline_score ?? "—"}%` : "—"}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">Without candidate rule</p>
                </div>

                <div className="rounded-lg bg-slate-800/70 border border-slate-700/60 p-4">
                  <p className="text-xs text-slate-400 font-medium">Latest Candidate Score</p>
                  <p className="text-2xl font-bold mt-1.5 text-teal-400">
                    {latestProposal ? `${latestVal.candidate_score ?? "—"}%` : "—"}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {latestProposal && typeof latestVal.improvement === "number"
                      ? `Delta: ${latestVal.improvement >= 0 ? "+" : ""}${latestVal.improvement} pp`
                      : "With candidate rule applied"}
                  </p>
                </div>

                <div className="rounded-lg bg-slate-800/70 border border-slate-700/60 p-4">
                  <p className="text-xs text-slate-400 font-medium">Accepted / Rejected</p>
                  <p className="text-2xl font-bold mt-1.5 text-white">
                    <span className="text-emerald-400">{stats.accepted_proposals ?? 0}</span>
                    <span className="text-slate-600 mx-1.5">/</span>
                    <span className="text-rose-400">{stats.rejected_proposals ?? 0}</span>
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {stats.total_proposals ?? 0} total proposal(s)
                  </p>
                </div>

                <div className="rounded-lg bg-slate-800/70 border border-slate-700/60 p-4">
                  <p className="text-xs text-slate-400 font-medium">Regressions Caught</p>
                  <p className="text-2xl font-bold mt-1.5 text-amber-400">
                    {totalRegressions}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Blocked from harming unrelated tasks
                  </p>
                </div>
              </div>

              {proposals.length === 0 ? (
                <div className="rounded-lg bg-slate-800/30 border border-dashed border-slate-700 p-6 text-center text-xs text-slate-400">
                  <p className="font-semibold text-slate-300">No learning validation runs recorded yet.</p>
                  <p className="mt-1 text-slate-500">
                    Submit negative feedback on a chat response and click &quot;Run Optimization &amp; Validation&quot; to evaluate a candidate rule.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <h3 className="text-sm font-semibold text-slate-200">Validation History</h3>
                  {proposals.map((p) => {
                    const val = p.validation_results || {};
                    const accepted = p.status === "accepted";
                    const regs = val.regressions || [];
                    return (
                      <div
                        key={p.proposal_id}
                        className="rounded-lg bg-slate-800/60 border border-slate-700/60 p-3.5 text-xs space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`px-2 py-0.5 rounded-full font-semibold border capitalize ${
                                accepted
                                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                                  : p.status === "inconclusive"
                                  ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                                  : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                              }`}
                            >
                              {p.status}
                            </span>
                            <span className="font-medium text-slate-100">{p.proposed_rule}</span>
                          </div>
                          <span className="text-slate-400 font-mono">
                            Base {val.baseline_score ?? "—"}% &rarr; Cand {val.candidate_score ?? "—"}% (
                            {val.passed_cases ?? 0}/{val.total_cases ?? 0} passed)
                          </span>
                        </div>
                        {regs.length > 0 && (
                          <p className="text-amber-300">
                            Regressions detected on: {regs.join(", ")}
                          </p>
                        )}
                        {p.rejection_reason && (
                          <p className="text-rose-300">
                            Rejection reason: {p.rejection_reason}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
      </section>

      {/* ─── 4. Live Backend Diagnostics ──────────────────────────────────── */}
      <section className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold">Live Backend Diagnostics</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Probe live API server availability and memory system connectivity.
            </p>
          </div>

          <button
            type="button"
            onClick={handleRefreshDiag}
            disabled={loadingDiag}
            className="bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs sm:text-sm font-medium px-3 py-1.5 rounded-lg flex items-center gap-2 transition-colors self-start sm:self-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
          >
            <svg
              className={`w-3.5 h-3.5 ${loadingDiag ? "animate-spin" : ""}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
            <span>Check Status</span>
          </button>
        </div>

        {/* Live Diagnostics Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="rounded-lg bg-slate-800/70 border border-slate-700/60 p-4">
            <p className="text-xs text-slate-400 font-medium">Backend Server</p>
            <div className="flex items-center gap-2 mt-2">
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  diagnostics.backend === "online"
                    ? "bg-emerald-400 animate-pulse"
                    : diagnostics.backend === "checking"
                    ? "bg-amber-400 animate-ping"
                    : "bg-rose-500"
                }`}
              ></span>
              <span className="font-semibold text-sm capitalize text-slate-200">
                {diagnostics.backend === "online"
                  ? "Connected (Online)"
                  : diagnostics.backend === "checking"
                  ? "Probing..."
                  : "Offline / Unreachable"}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-1 break-all">
              Target: {API_ENDPOINTS.health()}
            </p>
          </div>

          <div className="rounded-lg bg-slate-800/70 border border-slate-700/60 p-4">
            <p className="text-xs text-slate-400 font-medium">Memory API</p>
            <div className="flex items-center gap-2 mt-2">
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  diagnostics.memoryApi === "available"
                    ? "bg-emerald-400"
                    : diagnostics.memoryApi === "checking"
                    ? "bg-amber-400"
                    : "bg-rose-500"
                }`}
              ></span>
              <span className="font-semibold text-sm capitalize text-slate-200">
                {diagnostics.memoryApi === "available"
                  ? "Available"
                  : diagnostics.memoryApi === "checking"
                  ? "Probing..."
                  : "Unavailable"}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-1 break-all">
              Route: /memories/{encodeURIComponent(userId)}
            </p>
          </div>

          <div className="rounded-lg bg-slate-800/70 border border-slate-700/60 p-4">
            <p className="text-xs text-slate-400 font-medium">
              Stored Memories ({userId})
            </p>
            <p className="text-xl font-bold mt-1.5 text-teal-400">
              {diagnostics.memoryCount !== null ? diagnostics.memoryCount : "—"}
            </p>
            <p className="text-[11px] text-slate-500 mt-1">
              Live records count in store
            </p>
          </div>
        </div>

        {diagnostics.error && (
          <div className="rounded-lg bg-rose-950/30 border border-rose-800/40 p-3 text-xs text-rose-300">
            <span className="font-semibold">Diagnostic Note:</span>{" "}
            {diagnostics.error}
          </div>
        )}
      </section>

      {/* ─── 5. Evaluation Architecture Information ───────────────────────── */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 sm:p-6 text-xs text-slate-400 space-y-2">
        <h2 className="text-sm font-semibold text-slate-300">
          Evaluation Architecture Notice
        </h2>
        <ul className="list-disc list-inside space-y-1 leading-relaxed">
          <li>
            <strong className="text-slate-300">Offline Retrieval Benchmarking:</strong>{" "}
            Scenario benchmark suites run offline via{" "}
            <code className="text-slate-200 bg-slate-800 px-1 py-0.5 rounded break-all">
              backend/evaluation/baseline_vs_contextual.py
            </code>{" "}
            to measure contextual retrieval precision against keyword baselines.
          </li>
          <li>
            <strong className="text-slate-300">Candidate Rule Validation:</strong>{" "}
            Feedback-derived improvement proposals are evaluated locally via{" "}
            <code className="text-slate-200 bg-slate-800 px-1 py-0.5 rounded break-all">
              POST /learning/optimize
            </code>{" "}
            comparing baseline vs. candidate performance across independent validation cases with regression and data-leakage protection.
          </li>
          <li>
            <strong className="text-slate-300">Inference-Time Adaptation:</strong>{" "}
            Accepted behavioral guidelines improve prompt instructions at inference time; underlying Gemini model weights are never modified.
          </li>
        </ul>
      </section>
    </div>
  );
}

export default Evaluation;