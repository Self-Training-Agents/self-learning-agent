import { useState, useEffect } from "react";
import benchmarkData from "../../evaluations/baseline_vs_contextual_results.json";
import {
  API_BASE_URL,
  API_ENDPOINTS,
  apiFetch,
  buildApiHeaders,
  notifyAuthRequired,
  parseApiError,
} from "./api";
import { getCompletedInteractions } from "./interactions";

function Dashboard({
  userId = "demo_user",
  interactionCount: propInteractionCount,
  onRefreshInteractions,
  onNavigate,
}) {
  const [prevUserId, setPrevUserId] = useState(userId);
  const [backendStatus, setBackendStatus] = useState("checking");
  const [backendDetails, setBackendDetails] = useState(null);
  const [memories, setMemories] = useState([]);
  const [learningData, setLearningData] = useState(null);
  const [learningError, setLearningError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  if (userId !== prevUserId) {
    setPrevUserId(userId);
    setBackendStatus("checking");
    setMemories([]);
    setError(null);
    setLearningError(null);
    setLoading(true);
  }

  const interactionCount =
    typeof propInteractionCount === "number"
      ? propInteractionCount
      : getCompletedInteractions(userId);

  // ─── Data Fetching with Cancellation Cleanup ──────────────────────────────
  useEffect(() => {
    let ignore = false;

    async function fetchDashboardData() {
      let isOnline;
      let detailMsg;

      try {
        const healthRes = await fetch(API_ENDPOINTS.health());
        if (healthRes.ok) {
          isOnline = true;
          detailMsg = `Backend server is online and operational at ${API_BASE_URL}.`;
          try {
            const healthData =
              typeof healthRes.clone === "function"
                ? await healthRes.clone().json().catch(() => null)
                : await healthRes.json().catch(() => null);
            if (healthData?.auth_required) {
              notifyAuthRequired(true);
            }
          } catch {
            // Optional auth_required metadata
          }
        } else {
          isOnline = false;
          detailMsg = await parseApiError(
            healthRes,
            `Backend health returned HTTP status ${healthRes.status}.`
          );
        }
      } catch {
        isOnline = false;
        detailMsg = `Cannot connect to backend server at ${API_BASE_URL}. Ensure 'python run.py' is running.`;
      }

      let loadedMemories = [];
      let memErr = null;
      let loadedLearning = null;
      let learnErr = null;

      if (isOnline) {
        const [memResult, learnResult] = await Promise.allSettled([
          apiFetch(API_ENDPOINTS.memories(userId), {
            headers: buildApiHeaders(),
          }),
          apiFetch(API_ENDPOINTS.learningHistory(), {
            headers: buildApiHeaders(),
          }),
        ]);

        if (memResult.status === "fulfilled" && memResult.value.ok) {
          try {
            const data = await memResult.value.json();
            loadedMemories = Array.isArray(data.memories) ? data.memories : [];
          } catch {
            memErr = "Failed to parse memories response.";
          }
        } else if (memResult.status === "fulfilled") {
          memErr = await parseApiError(
            memResult.value,
            "Failed to load memories from backend."
          );
        } else {
          memErr = "Failed to load memories from backend.";
        }

        if (learnResult.status === "fulfilled" && learnResult.value.ok) {
          try {
            loadedLearning = await learnResult.value.json();
          } catch {
            learnErr = "Failed to parse learning history response.";
          }
        } else if (learnResult.status === "fulfilled") {
          learnErr = await parseApiError(
            learnResult.value,
            "Failed to load self-learning metrics from backend."
          );
        } else {
          learnErr = "Failed to load self-learning metrics from backend.";
        }
      } else {
        memErr = "Backend server is currently offline.";
        learnErr = "Backend server is currently offline.";
      }

      if (!ignore) {
        setBackendStatus(isOnline ? "online" : "offline");
        setBackendDetails(detailMsg);
        setMemories(loadedMemories);
        setLearningData(loadedLearning);
        setLearningError(learnErr);
        setError(memErr);
        setLoading(false);
      }
    }

    fetchDashboardData();

    return () => {
      ignore = true;
    };
  }, [userId, refreshTrigger]);

  const handleRefresh = () => {
    setLoading(true);
    setBackendStatus("checking");
    onRefreshInteractions?.();
    setRefreshTrigger((t) => t + 1);
  };

  // ─── Metrics Derivation ───────────────────────────────────────────────────
  const benchmarkScenariosCount =
    benchmarkData?.metrics?.total_scenarios ??
    benchmarkData?.results?.length ??
    15;
  const contextualAccuracy =
    benchmarkData?.metrics?.contextual_success_rate ?? 100.0;
  const baselineAccuracy =
    benchmarkData?.metrics?.baseline_success_rate ?? 53.33;

  const parseDate = (isoString) => {
    if (!isoString) return null;
    const d = new Date(isoString);
    return !isNaN(d.getTime()) ? d : null;
  };

  const formatDate = (dateObj) => {
    if (!dateObj) return "Unknown date";
    return dateObj.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  // Derive learning metrics from live backend /learning/history response
  const learningUnavailable =
    backendStatus === "offline" || Boolean(learningError) || !learningData;
  const memoriesUnavailable = backendStatus === "offline" || Boolean(error);
  const learningStats = learningData?.statistics || {};
  const activeGuidelines = Array.isArray(learningData?.active_guidance)
    ? learningData.active_guidance
    : [];
  const totalInteractions = learningStats.total_interactions ?? null;
  const positiveFeedback = learningStats.positive_feedback ?? null;
  const negativeFeedback = learningStats.negative_feedback ?? null;
  const totalProposals = learningStats.total_proposals ?? null;
  const acceptedImprovements = learningStats.accepted_proposals ?? null;
  const rejectedImprovements = learningStats.rejected_proposals ?? null;
  const activeGuidelinesCount =
    learningStats.active_rules_count ??
    (Array.isArray(learningData?.active_guidance) ? activeGuidelines.length : null);

  // Derive memory refinements strictly when updated_at is later than created_at
  const totalRefinements = memories.filter((m) => {
    const created = parseDate(m.created_at);
    const updated = parseDate(m.updated_at);
    return created && updated && updated.getTime() > created.getTime();
  }).length;

  // ─── Activity Events Derivation ───────────────────────────────────────────
  const activityEvents = [];

  memories.forEach((mem, index) => {
    const memKey = mem.id ?? index;
    const created = parseDate(mem.created_at);
    const updated = parseDate(mem.updated_at);
    const recalled = parseDate(mem.last_used_at);

    // Initial creation event
    if (created) {
      activityEvents.push({
        id: `mem-${memKey}-created`,
        date: created,
        typeLabel: "Knowledge Acquired",
        badgeStyle: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
        dotColor: "bg-emerald-400",
        content: mem.content,
        category: mem.type,
        scope: mem.scope,
      });
    }

    // Refinement event (only if updated later than created)
    if (created && updated && updated.getTime() > created.getTime()) {
      activityEvents.push({
        id: `mem-${memKey}-updated`,
        date: updated,
        typeLabel: "Memory Refined",
        badgeStyle: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
        dotColor: "bg-indigo-400",
        content: mem.content,
        category: mem.type,
        scope: mem.scope,
      });
    }

    // Latest recall event (if last_used_at exists)
    if (recalled) {
      activityEvents.push({
        id: `mem-${memKey}-recalled`,
        date: recalled,
        typeLabel: "Latest Recall",
        badgeStyle: "bg-amber-500/15 text-amber-300 border-amber-500/30",
        dotColor: "bg-amber-400",
        content: mem.content,
        category: mem.type,
        scope: mem.scope,
      });
    }
  });

  // Sort newest first and take top 5
  activityEvents.sort((a, b) => b.date.getTime() - a.date.getTime());
  const recentActivities = activityEvents.slice(0, 5);

  return (
    <div className="max-w-6xl mx-auto space-y-6 sm:space-y-8">
      {/* ─── Header & Refresh ──────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold mb-1.5 sm:mb-2">Agent Dashboard</h1>
          <p className="text-slate-400 text-sm sm:text-base">
            Live overview of agent health, stored knowledge, benchmark evaluations, and activity.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={loading}
          className="bg-slate-800 hover:bg-slate-700 disabled:opacity-60 border border-slate-700 text-slate-200 text-xs sm:text-sm font-medium px-4 py-2.5 rounded-lg flex items-center gap-2 transition-colors self-start sm:self-auto shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
        >
          <svg
            className={`w-4 h-4 text-teal-400 ${loading ? "animate-spin" : ""}`}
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
          <span>{loading ? "Checking..." : "Refresh Dashboard"}</span>
        </button>
      </div>

      {/* ─── Agent Status Card ─────────────────────────────────────────────── */}
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <span
              className={`h-3.5 w-3.5 rounded-full shrink-0 mt-1 sm:mt-0 ${
                backendStatus === "online"
                  ? "bg-emerald-500 animate-pulse"
                  : backendStatus === "checking"
                  ? "bg-amber-400 animate-ping"
                  : "bg-rose-500"
              }`}
            ></span>

            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-semibold text-slate-100 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span>Agent Status:</span>
                <span
                  className={
                    backendStatus === "online"
                      ? "text-emerald-400 font-bold"
                      : backendStatus === "checking"
                      ? "text-amber-400 font-medium"
                      : "text-rose-400 font-bold"
                  }
                >
                  {backendStatus === "online"
                    ? "Online & Operational"
                    : backendStatus === "checking"
                    ? "Probing Server..."
                    : "Offline / Unreachable"}
                </span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5 break-words">
                {backendDetails || "Connecting to FastAPI backend..."}
              </p>
            </div>
          </div>

          <span className="text-xs px-2.5 py-1 rounded-md font-mono bg-slate-800 border border-slate-700 text-slate-400 self-start sm:self-auto shrink-0 max-w-full break-all">
            {API_BASE_URL}
          </span>
        </div>
      </div>

      {/* ─── Dynamic Statistics Grid ───────────────────────────────────────── */}
      <h2 className="sr-only">Key Performance Statistics</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6">
        {/* 1. Total Interactions */}
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-slate-400 text-sm font-medium">Total Interactions</span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-teal-500/15 border border-teal-500/30 text-teal-300 font-mono whitespace-nowrap shrink-0">
                Live API
              </span>
            </div>
            <h3 className="text-3xl font-bold mt-2 text-white">
              {loading ? "..." : learningUnavailable || totalInteractions === null ? "—" : totalInteractions}
            </h3>
          </div>
          <p className="text-xs text-slate-500 mt-2">
            Persisted conversations • {interactionCount} local ({userId})
          </p>
        </div>

        {/* 2. User Feedback */}
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-slate-400 text-sm font-medium">User Feedback</span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono whitespace-nowrap shrink-0">
                Ratings
              </span>
            </div>
            <div className="flex items-baseline gap-3 mt-2">
              <span className="text-2xl font-bold text-emerald-400">
                {loading ? "..." : learningUnavailable || positiveFeedback === null ? "—" : `+${positiveFeedback}`}
              </span>
              <span className="text-slate-600">/</span>
              <span className="text-2xl font-bold text-rose-400">
                {loading ? "..." : learningUnavailable || negativeFeedback === null ? "—" : `-${negativeFeedback}`}
              </span>
            </div>
          </div>
          <p className="text-xs text-slate-500 mt-2">
            {(learningUnavailable || positiveFeedback === null || negativeFeedback === null) && !loading
              ? "Learning metrics unavailable"
              : "Positive vs. negative feedback"}
          </p>
        </div>

        {/* 3. Improvement Proposals */}
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-slate-400 text-sm font-medium">Improvement Proposals</span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 font-mono whitespace-nowrap shrink-0">
                Self-Learning
              </span>
            </div>
            <h3 className="text-3xl font-bold mt-2 text-indigo-400">
              {loading ? "..." : learningUnavailable || totalProposals === null ? "—" : totalProposals}
            </h3>
          </div>
          <p className="text-xs text-slate-500 mt-2">
            {learningUnavailable && !loading
              ? "Accepted: — | Rejected: —"
              : `Accepted: ${acceptedImprovements ?? "—"} | Rejected: ${rejectedImprovements ?? "—"}`}
          </p>
        </div>

        {/* 4. Active Learned Guidelines */}
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-slate-400 text-sm font-medium">Active Guidelines</span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-500/15 border border-purple-500/30 text-purple-300 font-mono whitespace-nowrap shrink-0">
                Validated
              </span>
            </div>
            <h3 className="text-3xl font-bold mt-2 text-teal-400">
              {loading ? "..." : learningUnavailable || activeGuidelinesCount === null ? "—" : activeGuidelinesCount}
            </h3>
          </div>
          <p className="text-xs text-slate-500 mt-2">
            {memoriesUnavailable && !loading
              ? `Memories (${userId}): —`
              : `Memories (${userId}): ${memories.length} | Refined: ${totalRefinements}`}
          </p>
        </div>
      </div>

      {/* ─── Active Learned Behavioral Guidelines ───────────────────────────── */}
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              Active Learned Behavioral Guidelines
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Validated rules derived from user feedback and applied to future responses (offline benchmark: {benchmarkScenariosCount} scenarios, {contextualAccuracy}% contextual vs {baselineAccuracy}% baseline).
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate?.("learning")}
            className="text-xs font-semibold text-teal-400 hover:text-teal-300 self-start sm:self-auto shrink-0"
          >
            Inspect Learning History &rarr;
          </button>
        </div>

        {loading ? (
          <div className="space-y-2 animate-pulse">
            <div className="h-10 bg-slate-800/60 rounded-lg"></div>
            <div className="h-10 bg-slate-800/60 rounded-lg"></div>
          </div>
        ) : learningError ? (
          <div className="rounded-lg bg-slate-800/40 border border-slate-700/60 p-4 text-xs text-slate-400">
            <p className="font-medium text-slate-300">{learningError}</p>
          </div>
        ) : activeGuidelines.length === 0 ? (
          <div className="rounded-lg bg-slate-800/30 border border-dashed border-slate-700/60 p-5 text-center text-xs text-slate-400">
            <p className="font-semibold text-slate-300">No active behavioral guidelines yet.</p>
            <p className="mt-1 text-slate-500">
              Submit feedback in Chat and run optimization in Learning History or Evaluation to validate and activate improvements.
            </p>
          </div>
        ) : (
          <ul className="space-y-2">
            {activeGuidelines.map((rule, idx) => (
              <li
                key={typeof rule === "string" && rule ? `${rule}-${idx}` : idx}
                className="rounded-lg bg-slate-800/60 border border-emerald-500/25 px-3.5 py-2.5 text-xs sm:text-sm text-slate-200 flex items-start gap-2.5"
              >
                <span className="mt-1 h-2 w-2 rounded-full bg-emerald-400 shrink-0" />
                <span>{rule}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* ─── Quick Actions ─────────────────────────────────────────────────── */}
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-100">Quick Navigation</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Direct shortcuts to the core modules of the Self-Learning Agent.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <button
            type="button"
            onClick={() => onNavigate?.("chat")}
            className="p-4 rounded-lg bg-slate-800/70 hover:bg-slate-800 border border-slate-700 hover:border-teal-500/50 text-left transition-all group flex flex-col justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
          >
            <div>
              <div className="w-8 h-8 rounded-lg bg-teal-500/15 text-teal-400 border border-teal-500/30 flex items-center justify-center mb-3">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
                </svg>
              </div>
              <h3 className="font-semibold text-sm text-slate-200 group-hover:text-teal-400 transition-colors">
                Chat with Agent
              </h3>
              <p className="text-xs text-slate-400 mt-1 line-clamp-2">
                Converse with the agent and automatically build long-term memory context.
              </p>
            </div>
            <span className="text-xs font-semibold text-teal-400 mt-3 flex items-center gap-1">
              Open Chat &rarr;
            </span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate?.("memory")}
            className="p-4 rounded-lg bg-slate-800/70 hover:bg-slate-800 border border-slate-700 hover:border-teal-500/50 text-left transition-all group flex flex-col justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
          >
            <div>
              <div className="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 border border-purple-500/30 flex items-center justify-center mb-3">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                </svg>
              </div>
              <h3 className="font-semibold text-sm text-slate-200 group-hover:text-teal-400 transition-colors">
                Memory Management
              </h3>
              <p className="text-xs text-slate-400 mt-1 line-clamp-2">
                Search, filter, and inspect extracted personal preferences and facts.
              </p>
            </div>
            <span className="text-xs font-semibold text-teal-400 mt-3 flex items-center gap-1">
              View Memories &rarr;
            </span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate?.("learning")}
            className="p-4 rounded-lg bg-slate-800/70 hover:bg-slate-800 border border-slate-700 hover:border-teal-500/50 text-left transition-all group flex flex-col justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
          >
            <div>
              <div className="w-8 h-8 rounded-lg bg-amber-500/15 text-amber-400 border border-amber-500/30 flex items-center justify-center mb-3">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </div>
              <h3 className="font-semibold text-sm text-slate-200 group-hover:text-teal-400 transition-colors">
                Learning History
              </h3>
              <p className="text-xs text-slate-400 mt-1 line-clamp-2">
                Trace chronological memory acquisition, updates, and utilization rates.
              </p>
            </div>
            <span className="text-xs font-semibold text-teal-400 mt-3 flex items-center gap-1">
              View Timeline &rarr;
            </span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate?.("evaluation")}
            className="p-4 rounded-lg bg-slate-800/70 hover:bg-slate-800 border border-slate-700 hover:border-teal-500/50 text-left transition-all group flex flex-col justify-between focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
          >
            <div>
              <div className="w-8 h-8 rounded-lg bg-indigo-500/15 text-indigo-400 border border-indigo-500/30 flex items-center justify-center mb-3">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                </svg>
              </div>
              <h3 className="font-semibold text-sm text-slate-200 group-hover:text-teal-400 transition-colors">
                Evaluation Benchmarks
              </h3>
              <p className="text-xs text-slate-400 mt-1 line-clamp-2">
                Analyze semantic vs. baseline keyword retrieval benchmark metrics.
              </p>
            </div>
            <span className="text-xs font-semibold text-teal-400 mt-3 flex items-center gap-1">
              Explore Suite &rarr;
            </span>
          </button>
        </div>
      </div>

      {/* ─── Recent Knowledge Activity Section ─────────────────────────────── */}
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 sm:p-6 space-y-4">
        <div>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-100">
              Recent Knowledge Activity
            </h2>
            <span className="text-xs text-slate-500">
              Latest {recentActivities.length} available memory event(s)
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Real memory events extracted and saved by your AI agent.
          </p>
        </div>

        {/* Explanatory notice regarding last_used_at */}
        <div className="text-[11px] text-slate-400/90 bg-slate-800/40 border border-slate-800 rounded-lg p-2.5 flex items-center gap-2">
          <svg className="w-3.5 h-3.5 text-teal-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <span>
            Notice: &quot;Latest Recall&quot; timestamps indicate the latest known contextual recall event recorded by the backend, not an exhaustive query history.
          </span>
        </div>

        {loading ? (
          <div className="space-y-3 animate-pulse pt-2">
            {[1, 2, 3].map((n) => (
              <div key={n} className="rounded-lg bg-slate-800/50 border border-slate-700/40 p-3.5 space-y-2">
                <div className="flex justify-between w-1/4 h-3.5 bg-slate-700 rounded"></div>
                <div className="w-3/4 h-3.5 bg-slate-700 rounded"></div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="rounded-lg bg-slate-800/40 border border-slate-700/60 p-6 text-center text-xs text-slate-400">
            <p className="font-medium text-slate-300">
              {backendStatus === "offline"
                ? "Memory feed unavailable while backend is offline."
                : error}
            </p>
            <p className="mt-1 text-slate-500">
              {backendStatus === "offline"
                ? "Start the backend server to load recent knowledge activity."
                : "Refresh the dashboard once the memories endpoint recovers."}
            </p>
          </div>
        ) : recentActivities.length === 0 ? (
          <div className="rounded-lg bg-slate-800/30 border border-dashed border-slate-700/60 p-6 text-center text-xs text-slate-400">
            <p className="font-semibold text-slate-300">No knowledge activity recorded yet for {userId}.</p>
            <p className="mt-1 text-slate-500">
              Start a conversation in the Chat tab; facts and preferences will be extracted and cataloged here automatically.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {recentActivities.map((ev) => (
              <div
                key={ev.id}
                className="rounded-lg bg-slate-800/60 border border-slate-700/50 p-3.5 sm:p-4 hover:border-slate-600 transition-colors"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium border ${ev.badgeStyle}`}>
                      {ev.typeLabel}
                    </span>

                    {ev.category && (
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-slate-700/50 text-slate-300 border border-slate-600/50 capitalize">
                        {ev.category.replace(/_/g, " ")}
                      </span>
                    )}

                    {ev.scope && (
                      <span className="text-[11px] px-2 py-0.5 rounded-md bg-slate-700/30 text-slate-400 border border-slate-700/50">
                        {ev.scope}
                      </span>
                    )}
                  </div>

                  <span className="text-[11px] text-slate-400">
                    {formatDate(ev.date)}
                  </span>
                </div>

                <p className="text-xs sm:text-sm text-slate-200 leading-relaxed break-words">
                  {ev.content}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default Dashboard;
