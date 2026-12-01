import { useState, useEffect } from "react";

const TIMELINE_FILTERS = [
  { id: "all", label: "All Events" },
  { id: "acquired", label: "Knowledge Acquired" },
  { id: "updated", label: "Knowledge Updated" },
  { id: "recalled", label: "Context Recalled" },
];

const KNOWN_CATEGORIES = [
  { key: "preference", label: "Preference", color: "bg-purple-500/15 text-purple-300 border-purple-500/30" },
  { key: "interest", label: "Interest", color: "bg-amber-500/15 text-amber-300 border-amber-500/30" },
  { key: "goal", label: "Goal", color: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" },
  { key: "skill", label: "Skill", color: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30" },
  { key: "habit", label: "Habit", color: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30" },
  { key: "personal_context", label: "Personal Context", color: "bg-rose-500/15 text-rose-300 border-rose-500/30" },
];

function LearningHistory() {
  const [userId, setUserId] = useState("demo_user");
  const [inputUserId, setInputUserId] = useState("demo_user");
  const [memories, setMemories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [activeFilter, setActiveFilter] = useState("all");
  const [refreshCount, setRefreshCount] = useState(0);

  // ─── API Integration with Cancellation Cleanup ─────────────────────────────
  useEffect(() => {
    let ignore = false;

    async function fetchLearningData() {
      try {
        const response = await fetch(
          `http://127.0.0.1:8000/memories/${encodeURIComponent(userId.trim())}`
        );

        if (!response.ok) {
          let errorDetail = `Backend returned status ${response.status} (${response.statusText})`;
          try {
            const errData = await response.json();
            if (errData?.detail) {
              errorDetail =
                typeof errData.detail === "string"
                  ? errData.detail
                  : JSON.stringify(errData.detail);
            }
          } catch {
            // Ignore JSON parsing errors for error responses
          }
          throw new Error(errorDetail);
        }

        const data = await response.json();
        if (!ignore) {
          setMemories(Array.isArray(data.memories) ? data.memories : []);
          setError(null);
        }
      } catch (err) {
        if (!ignore) {
          console.error("Learning history fetch error:", err);
          let errorMessage = err.message || "Failed to load learning history.";
          if (
            err.message &&
            err.message.toLowerCase().includes("failed to fetch")
          ) {
            errorMessage =
              "Cannot connect to the AI backend. Please make sure the backend server is running.";
          }
          setError(errorMessage);
          setMemories([]);
        }
      } finally {
        if (!ignore) {
          setLoading(false);
        }
      }
    }

    if (userId.trim()) {
      fetchLearningData();
    }

    return () => {
      ignore = true;
    };
  }, [userId, refreshCount]);

  // ─── User Actions ─────────────────────────────────────────────────────────
  const handleUserSubmit = (e) => {
    e.preventDefault();
    const nextUser = inputUserId.trim();
    if (nextUser && nextUser !== userId) {
      setLoading(true);
      setUserId(nextUser);
    } else {
      setLoading(true);
      setRefreshCount((c) => c + 1);
    }
  };

  const handleRefresh = () => {
    setLoading(true);
    setRefreshCount((c) => c + 1);
  };

  // ─── Date Parsing & Formatting ────────────────────────────────────────────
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

  // ─── Learning Statistics (Calculated from actual API response) ─────────────
  const totalAcquired = memories.length;

  const totalUpdated = memories.filter((m) => {
    const created = parseDate(m.created_at);
    const updated = parseDate(m.updated_at);
    return created && updated && updated.getTime() > created.getTime();
  }).length;

  const totalRecalled = memories.filter((m) => {
    return parseDate(m.last_used_at) !== null;
  }).length;

  const utilizationRate =
    totalAcquired > 0 ? Math.round((totalRecalled / totalAcquired) * 100) : 0;

  // ─── Category Distribution (Calculated from actual memories) ───────────────
  const categoryCounts = memories.reduce((acc, m) => {
    const type = (m.type || "").toLowerCase().trim().replace(/[\s-]+/g, "_");
    if (KNOWN_CATEGORIES.some((c) => c.key === type)) {
      acc[type] = (acc[type] || 0) + 1;
    } else {
      acc["other"] = (acc["other"] || 0) + 1;
    }
    return acc;
  }, {});

  // ─── Knowledge Evolution Timeline Events Generation ────────────────────────
  const events = [];

  memories.forEach((mem, index) => {
    const created = parseDate(mem.created_at);
    const updated = parseDate(mem.updated_at);
    const recalled = parseDate(mem.last_used_at);

    // 1. Knowledge Acquired event (for each valid created_at)
    if (created) {
      events.push({
        id: `${index}-acquired`,
        type: "acquired",
        typeLabel: "Knowledge Acquired",
        date: created,
        content: mem.content,
        category: mem.type,
        scope: mem.scope,
        badgeStyle: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
        dotColor: "bg-emerald-400",
      });
    }

    // 2. Knowledge Updated event (only when updated_at is later than created_at)
    if (created && updated && updated.getTime() > created.getTime()) {
      events.push({
        id: `${index}-updated`,
        type: "updated",
        typeLabel: "Knowledge Updated",
        date: updated,
        content: mem.content,
        category: mem.type,
        scope: mem.scope,
        badgeStyle: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
        dotColor: "bg-indigo-400",
      });
    }

    // 3. Context Recalled event (one event for valid last_used_at)
    if (recalled) {
      events.push({
        id: `${index}-recalled`,
        type: "recalled",
        typeLabel: "Context Recalled",
        date: recalled,
        content: mem.content,
        category: mem.type,
        scope: mem.scope,
        badgeStyle: "bg-amber-500/15 text-amber-300 border-amber-500/30",
        dotColor: "bg-amber-400",
      });
    }
  });

  // Sort chronological timeline newest first
  events.sort((a, b) => b.date.getTime() - a.date.getTime());

  // Filter events client-side without re-fetching
  const filteredEvents = events.filter((ev) => {
    if (activeFilter === "all") return true;
    return ev.type === activeFilter;
  });

  return (
    <div className="max-w-6xl mx-auto">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6 sm:mb-8">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold mb-1.5 sm:mb-2">Learning History</h1>
          <p className="text-slate-400 text-sm sm:text-base">
            Track knowledge acquisition, updates, and contextual memory usage over time.
          </p>
        </div>

        {/* User Switcher and Refresh */}
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <form onSubmit={handleUserSubmit} className="flex items-center gap-2 min-w-0">
            <label htmlFor="userIdInput" className="sr-only">
              User ID
            </label>
            <div className="relative min-w-0">
              <span className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-500 text-xs">
                User:
              </span>
              <input
                id="userIdInput"
                type="text"
                value={inputUserId}
                onChange={(e) => setInputUserId(e.target.value)}
                placeholder="user_id"
                className="bg-slate-900 border border-slate-700 rounded-lg pl-12 pr-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-teal-500 w-36 sm:w-44 transition-colors"
              />
            </div>
            <button
              type="submit"
              className="bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium px-3 py-2 rounded-lg border border-slate-700 transition-colors shrink-0"
            >
              Switch
            </button>
          </form>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            title="Refresh learning history"
            className="bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white p-2 sm:px-4 sm:py-2 rounded-lg font-medium text-sm flex items-center gap-2 transition-colors shrink-0"
          >
            <svg
              className={`w-4 h-4 ${loading ? "animate-spin" : ""}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {/* Dismissible Connection Error Banner */}
      {error && (
        <div className="mb-6 bg-rose-950/40 border border-rose-800/60 rounded-xl px-4 py-3 flex items-start justify-between gap-3 text-sm text-rose-200">
          <div className="flex items-start gap-2.5">
            <svg
              className="w-5 h-5 text-rose-400 shrink-0 mt-0.5"
              viewBox="0 0 20 20"
              fill="currentColor"
            >
              <path
                fillRule="evenodd"
                d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z"
                clipRule="evenodd"
              />
            </svg>
            <div>
              <span className="font-semibold text-rose-300">Connection Error:</span>{" "}
              {error}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-rose-400 hover:text-rose-200 text-xs px-2 py-0.5 rounded hover:bg-rose-900/50 transition-colors"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Learning Statistics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6 mb-8">
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
          <p className="text-slate-400 text-sm font-medium">Knowledge Acquired</p>
          <h2 className="text-3xl font-bold mt-2 text-white">
            {loading && memories.length === 0 ? "..." : totalAcquired}
          </h2>
          <p className="text-xs text-slate-500 mt-1">Total learned facts</p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
          <p className="text-slate-400 text-sm font-medium">Knowledge Updated</p>
          <h2 className="text-3xl font-bold mt-2 text-indigo-400">
            {loading && memories.length === 0 ? "..." : totalUpdated}
          </h2>
          <p className="text-xs text-slate-500 mt-1">Refined after creation</p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
          <p className="text-slate-400 text-sm font-medium">Knowledge Recalled</p>
          <h2 className="text-3xl font-bold mt-2 text-amber-400">
            {loading && memories.length === 0 ? "..." : totalRecalled}
          </h2>
          <p className="text-xs text-slate-500 mt-1">Retrieved in conversation</p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
          <p className="text-slate-400 text-sm font-medium">Utilization Rate</p>
          <h2 className="text-3xl font-bold mt-2 text-teal-400">
            {loading && memories.length === 0 ? "..." : `${utilizationRate}%`}
          </h2>
          <p className="text-xs text-slate-500 mt-1">Memories actively reused</p>
        </div>
      </div>

      {/* Category Distribution Section */}
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 mb-8">
        <h2 className="text-base sm:text-lg font-semibold mb-3">
          Knowledge Distribution by Category
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3">
          {KNOWN_CATEGORIES.map((cat) => {
            const count = categoryCounts[cat.key] || 0;
            return (
              <div
                key={cat.key}
                className="rounded-lg bg-slate-800/60 border border-slate-700/50 p-3 flex flex-col justify-between"
              >
                <span className="text-xs text-slate-400 capitalize">{cat.label}</span>
                <span className="text-xl font-bold text-slate-200 mt-1">{count}</span>
              </div>
            );
          })}
          <div className="rounded-lg bg-slate-800/60 border border-slate-700/50 p-3 flex flex-col justify-between">
            <span className="text-xs text-slate-400">Other / Unknown</span>
            <span className="text-xl font-bold text-slate-200 mt-1">
              {categoryCounts["other"] || 0}
            </span>
          </div>
        </div>
      </div>

      {/* Knowledge Evolution Timeline Section */}
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div>
            <h2 className="text-xl font-semibold">Knowledge Evolution Timeline</h2>
            <p className="text-xs text-slate-400 mt-1">
              Chronological log of memory creation, updates, and contextual recalls
            </p>
          </div>

          {/* Timeline Filter Pills */}
          <div className="flex flex-wrap gap-2">
            {TIMELINE_FILTERS.map((f) => {
              const isActive = activeFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setActiveFilter(f.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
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

        {/* Loading Skeleton */}
        {loading && memories.length === 0 ? (
          <div className="space-y-4 animate-pulse">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="rounded-lg bg-slate-800/50 border border-slate-700/40 p-4 space-y-2"
              >
                <div className="flex justify-between w-1/3 h-4 bg-slate-700 rounded"></div>
                <div className="w-3/4 h-4 bg-slate-700 rounded"></div>
                <div className="w-1/4 h-3 bg-slate-700/50 rounded"></div>
              </div>
            ))}
          </div>
        ) : memories.length === 0 ? (
          /* Empty State: No memories stored */
          <div className="rounded-lg bg-slate-800/40 border border-dashed border-slate-700 p-8 text-center my-4">
            <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-slate-700/50 flex items-center justify-center text-slate-400">
              <svg
                className="w-6 h-6"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.5"
                  d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
            </div>
            <h3 className="text-base font-semibold text-slate-300">
              No learning history recorded yet for &quot;{userId}&quot;
            </h3>
            <p className="text-sm text-slate-500 max-w-md mx-auto mt-2">
              As you converse with the agent, extracted personal knowledge,
              refinements, and retrieval events will be cataloged on this timeline.
            </p>
          </div>
        ) : filteredEvents.length === 0 ? (
          /* Empty State: Filter produced no events */
          <div className="rounded-lg bg-slate-800/30 border border-slate-700/60 p-8 text-center my-4">
            <p className="text-slate-400 font-medium">
              No events found for filter &quot;
              {TIMELINE_FILTERS.find((f) => f.id === activeFilter)?.label}&quot;.
            </p>
            <button
              type="button"
              onClick={() => setActiveFilter("all")}
              className="mt-3 text-xs font-semibold text-teal-400 hover:text-teal-300 px-3 py-1.5 rounded-lg bg-teal-500/10 border border-teal-500/20 transition-colors"
            >
              Reset filter to All Events
            </button>
          </div>
        ) : (
          /* Timeline Feed */
          <div className="relative pl-6 sm:pl-8 space-y-6 before:absolute before:left-2 sm:before:left-3 before:top-3 before:bottom-3 before:w-0.5 before:bg-slate-800">
            {filteredEvents.map((ev) => (
              <div key={ev.id} className="relative group">
                {/* Node dot on vertical line */}
                <span
                  className={`absolute -left-[21px] sm:-left-[27px] top-4 w-3.5 h-3.5 rounded-full border-2 border-slate-900 ${ev.dotColor} shadow`}
                ></span>

                {/* Event Card */}
                <div className="rounded-xl bg-slate-800/80 border border-slate-700/60 p-4 sm:p-5 hover:border-slate-600 transition-all shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-xs px-2.5 py-0.5 rounded-full font-medium border ${ev.badgeStyle}`}
                      >
                        {ev.typeLabel}
                      </span>

                      {ev.category && (
                        <span className="text-xs px-2 py-0.5 rounded-md bg-slate-700/50 text-slate-300 border border-slate-600/50 capitalize">
                          {ev.category.replace(/_/g, " ")}
                        </span>
                      )}

                      {ev.scope && (
                        <span className="text-xs px-2 py-0.5 rounded-md bg-slate-700/30 text-slate-400 border border-slate-700/50">
                          {ev.scope}
                        </span>
                      )}
                    </div>

                    <span className="text-xs text-slate-400">
                      {formatDate(ev.date)}
                    </span>
                  </div>

                  <p className="text-sm sm:text-base font-medium text-slate-100 leading-relaxed mt-2 break-words">
                    {ev.content}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default LearningHistory;