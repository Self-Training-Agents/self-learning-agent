import { useState, useEffect } from "react";
import { API_ENDPOINTS, buildApiHeaders } from "./api";

const CATEGORIES = [
  { id: "all", label: "All" },
  { id: "preference", label: "Preference" },
  { id: "interest", label: "Interest" },
  { id: "goal", label: "Goal" },
  { id: "skill", label: "Skill" },
  { id: "habit", label: "Habit" },
  { id: "personal_context", label: "Personal Context" },
];

function Memory({ userId = "demo_user", onUserIdChange }) {
  const [inputUserId, setInputUserId] = useState(userId);
  const [prevUserId, setPrevUserId] = useState(userId);
  const [memories, setMemories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [refreshCount, setRefreshCount] = useState(0);
  const [fetchedAt, setFetchedAt] = useState(() => Date.now());
  const [deletingId, setDeletingId] = useState(null);

  if (userId !== prevUserId) {
    setPrevUserId(userId);
    setInputUserId(userId);
    setLoading(true);
  }

  useEffect(() => {
    let ignore = false;

    async function loadData() {
      try {
        const response = await fetch(
          API_ENDPOINTS.memories(userId.trim())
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
          setFetchedAt(Date.now());
          setError(null);
          setLoadFailed(false);
        }
      } catch (err) {
        if (!ignore) {
          console.error("Memory fetch error:", err);
          let errorMessage = err.message || "Failed to load memories.";
          if (
            err.message &&
            err.message.toLowerCase().includes("failed to fetch")
          ) {
            errorMessage =
              "Cannot connect to the AI backend. Please make sure the backend server is running.";
          }
          setError(errorMessage);
          setLoadFailed(true);
          setMemories([]);
        }
      } finally {
        if (!ignore) {
          setLoading(false);
        }
      }
    }

    if (userId.trim()) {
      loadData();
    }

    return () => {
      ignore = true;
    };
  }, [userId, refreshCount]);

  const handleUserSubmit = (e) => {
    e.preventDefault();
    const nextUser = inputUserId.trim();
    if (!nextUser) {
      setInputUserId(userId);
      return;
    }
    if (nextUser !== userId) {
      setLoading(true);
      onUserIdChange?.(nextUser);
    } else {
      setLoading(true);
      setRefreshCount((c) => c + 1);
    }
  };

  const handleRefresh = () => {
    setLoading(true);
    setRefreshCount((c) => c + 1);
  };

  const handleDeleteMemory = async (mem) => {
    if (!mem?.id || deletingId !== null) return;
    setDeletingId(mem.id);
    setError(null);
    try {
      const res = await fetch(
        API_ENDPOINTS.deleteMemory(userId.trim(), mem.id),
        {
          method: "DELETE",
          headers: buildApiHeaders(),
        }
      );
      if (!res.ok) {
        let detail = `Failed to delete memory (${res.status})`;
        try {
          const errData = await res.json();
          if (errData?.detail) detail = errData.detail;
        } catch {
          // Ignore parse error
        }
        throw new Error(detail);
      }
      setMemories((prev) => prev.filter((item) => item.id !== mem.id));
    } catch (err) {
      setError(err.message || "Failed to delete memory.");
    } finally {
      setDeletingId(null);
    }
  };

  const formatDate = (isoString) => {
    if (!isoString) return "Never";
    try {
      const date = new Date(isoString);
      if (isNaN(date.getTime())) return isoString;
      return date.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return isoString;
    }
  };

  const getTypeBadgeStyle = (type) => {
    const norm = (type || "").toLowerCase().trim().replace(/[\s-]+/g, "_");
    switch (norm) {
      case "preference":
        return "bg-purple-500/15 text-purple-300 border-purple-500/30";
      case "interest":
        return "bg-amber-500/15 text-amber-300 border-amber-500/30";
      case "goal":
        return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
      case "skill":
        return "bg-cyan-500/15 text-cyan-300 border-cyan-500/30";
      case "habit":
        return "bg-indigo-500/15 text-indigo-300 border-indigo-500/30";
      case "personal_context":
        return "bg-rose-500/15 text-rose-300 border-rose-500/30";
      default:
        return "bg-slate-700/40 text-slate-300 border-slate-600/40";
    }
  };

  // ─── Statistics Calculation (Pure from state) ────────────────────────────
  const totalMemories = memories.length;

  const distinctCategories = new Set(
    memories.map((m) => m.type?.toLowerCase().trim()).filter(Boolean)
  ).size;

  const sevenDaysAgo = fetchedAt - 7 * 24 * 60 * 60 * 1000;
  const recentlyUpdated = memories.filter((m) => {
    const timestamp = m.updated_at || m.created_at;
    if (!timestamp) return false;
    try {
      const time = new Date(timestamp).getTime();
      return time >= sevenDaysAgo;
    } catch {
      return false;
    }
  }).length;

  // ─── Search & Category Filtering ──────────────────────────────────────────
  const filteredMemories = memories.filter((m) => {
    if (selectedCategory !== "all") {
      const normType = (m.type || "").toLowerCase().trim().replace(/[\s-]+/g, "_");
      if (normType !== selectedCategory) return false;
    }

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      const content = (m.content || "").toLowerCase();
      const type = (m.type || "").toLowerCase();
      const scope = (m.scope || "").toLowerCase();
      const source = (m.source || "").toLowerCase();
      return (
        content.includes(q) ||
        type.includes(q) ||
        scope.includes(q) ||
        source.includes(q)
      );
    }

    return true;
  });

  return (
    <div className="max-w-6xl mx-auto">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6 sm:mb-8">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold mb-1.5 sm:mb-2">Agent Memory</h1>
          <p className="text-slate-400 text-sm sm:text-base">
            View and explore long-term memories extracted and saved by your AI agent.
          </p>
        </div>

        {/* User Switcher & Refresh Controls */}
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
                className="bg-slate-900 border border-slate-700 rounded-lg pl-12 pr-3 py-2 text-sm text-white placeholder-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:border-transparent w-36 sm:w-44 transition-colors"
              />
            </div>
            <button
              type="submit"
              className="bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium px-3 py-2 rounded-lg border border-slate-700 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
            >
              Switch
            </button>
          </form>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            title="Refresh memories"
            aria-label="Refresh memories"
            className="bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white p-2 sm:px-4 sm:py-2 rounded-lg font-medium text-sm flex items-center gap-2 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
          >
            <svg
              className={`w-4 h-4 ${loading ? "animate-spin" : ""}`}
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
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {/* Dismissible Error Banner */}
      {error && (
        <div
          role="alert"
          className="mb-6 bg-rose-950/40 border border-rose-800/60 rounded-xl px-4 py-3 flex items-start justify-between gap-3 text-sm text-rose-200"
        >
          <div className="flex items-start gap-2.5">
            <svg
              className="w-5 h-5 text-rose-400 shrink-0 mt-0.5"
              viewBox="0 0 20 20"
              fill="currentColor"
              aria-hidden="true"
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
            aria-label="Dismiss connection error"
            className="text-rose-400 hover:text-rose-200 text-xs px-2 py-0.5 rounded hover:bg-rose-900/50 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Statistics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6 mb-8">
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 sm:p-6 shadow-sm">
          <p className="text-slate-400 text-sm font-medium">Total Memories</p>
          <h2 className="text-3xl font-bold mt-2 text-white">
            {loading ? "..." : totalMemories}
          </h2>
          <p className="text-xs text-slate-500 mt-1">For user: {userId}</p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 sm:p-6 shadow-sm">
          <p className="text-slate-400 text-sm font-medium">Distinct Categories</p>
          <h2 className="text-3xl font-bold mt-2 text-teal-400">
            {loading ? "..." : distinctCategories}
          </h2>
          <p className="text-xs text-slate-500 mt-1">Types of stored facts</p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 sm:p-6 shadow-sm">
          <p className="text-slate-400 text-sm font-medium">Recent Updates</p>
          <h2 className="text-3xl font-bold mt-2 text-indigo-400">
            {loading ? "..." : recentlyUpdated}
          </h2>
          <p className="text-xs text-slate-500 mt-1">Active within last 7 days</p>
        </div>
      </div>

      {/* Search and Category Filters */}
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 mb-8 space-y-4">
        {/* Search Input */}
        <div className="relative">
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
            placeholder="Search memories by content, scope, keyword, or source..."
            aria-label="Search memories"
            className={`w-full bg-slate-800 border border-slate-700 rounded-lg pl-10 py-2.5 text-sm sm:text-base text-white placeholder-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:border-transparent transition-colors ${
              searchQuery ? "pr-14" : "pr-4"
            }`}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search query"
              className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-white text-xs rounded-r-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              Clear
            </button>
          )}
        </div>

        {/* Category Pills */}
        <div className="flex flex-wrap gap-2 pt-1">
          {CATEGORIES.map((cat) => {
            const isActive = selectedCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => setSelectedCategory(cat.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900 ${
                  isActive
                    ? "bg-teal-600 text-white border-teal-500 shadow-sm"
                    : "bg-slate-800 text-slate-400 border-slate-700 hover:text-white hover:bg-slate-700/60"
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Stored Memories Section */}
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-semibold">Stored Memories</h2>
          <span className="text-xs text-slate-400">
            Showing {filteredMemories.length} of {totalMemories}
          </span>
        </div>

        {/* Loading Skeleton */}
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {[1, 2, 3, 4].map((n) => (
              <div
                key={n}
                className="rounded-lg bg-slate-800/60 border border-slate-700/50 p-5 animate-pulse space-y-3"
              >
                <div className="flex gap-2">
                  <div className="h-5 w-20 bg-slate-700 rounded-full"></div>
                  <div className="h-5 w-16 bg-slate-700 rounded-full"></div>
                </div>
                <div className="h-4 bg-slate-700 rounded w-5/6"></div>
                <div className="h-4 bg-slate-700 rounded w-2/3"></div>
                <div className="h-3 bg-slate-700/50 rounded w-1/2 pt-2"></div>
              </div>
            ))}
          </div>
        ) : error || loadFailed ? (
          /* Error State: Backend failed to respond */
          <div className="rounded-lg bg-rose-950/20 border border-rose-800/40 p-8 text-center my-4">
            <p className="text-rose-200 font-medium">
              Unable to load memories for &quot;{userId}&quot;.
            </p>
            <p className="text-xs text-slate-400 mt-1">
              Make sure the backend server is running, then try again.
            </p>
            <button
              type="button"
              onClick={handleRefresh}
              className="mt-4 text-xs font-semibold text-rose-200 hover:text-white px-3.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
            >
              Retry
            </button>
          </div>
        ) : memories.length === 0 ? (
          /* Empty State: No memories stored for user */
          <div className="rounded-lg bg-slate-800/50 border border-dashed border-slate-700 p-8 text-center my-4">
            <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-slate-700/50 flex items-center justify-center text-slate-400">
              <svg
                className="w-6 h-6"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.5"
                  d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"
                />
              </svg>
            </div>
            <h3 className="text-base font-semibold text-slate-300">
              No memories stored yet for &quot;{userId}&quot;
            </h3>
            <p className="text-sm text-slate-500 max-w-md mx-auto mt-2">
              As you chat with the agent in the Chat tab, personal preferences,
              goals, and facts will be automatically extracted and saved here.
            </p>
          </div>
        ) : filteredMemories.length === 0 ? (
          /* Empty State: Search or filter produced no results */
          <div className="rounded-lg bg-slate-800/40 border border-slate-700/60 p-8 text-center my-4">
            <p className="text-slate-400 font-medium">
              No memories match your query or selected category.
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Try adjusting your search terms or filter selection.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setSelectedCategory("all");
              }}
              className="mt-4 text-xs font-semibold text-teal-400 hover:text-teal-300 px-3 py-1.5 rounded-lg bg-teal-500/10 border border-teal-500/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              Clear filters
            </button>
          </div>
        ) : (
          /* Grid of Memory Cards */
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredMemories.map((mem, index) => {
              const importancePercent = Math.round(
                (typeof mem.importance === "number" ? mem.importance : 0.5) * 100
              );
              const confidencePercent = Math.round(
                (typeof mem.confidence === "number"
                  ? mem.confidence
                  : mem.importance ?? 0.5) * 100
              );

              return (
                <div
                  key={index}
                  className="rounded-xl bg-slate-800/80 border border-slate-700/60 p-5 flex flex-col justify-between hover:border-slate-600 transition-all shadow-sm"
                >
                  <div>
                    {/* Top Badges Row & Delete Button */}
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-xs px-2.5 py-0.5 rounded-full font-medium border capitalize ${getTypeBadgeStyle(
                            mem.type
                          )}`}
                        >
                          {mem.type ? mem.type.replace(/_/g, " ") : "Context"}
                        </span>

                        {mem.scope && (
                          <span className="text-xs px-2.5 py-0.5 rounded-full font-medium bg-slate-700/60 text-slate-300 border border-slate-600/60">
                            {mem.scope}
                          </span>
                        )}
                      </div>

                      {mem.id && (
                        <button
                          type="button"
                          onClick={() => handleDeleteMemory(mem)}
                          disabled={deletingId === mem.id}
                          title="Delete memory"
                          aria-label="Delete memory"
                          className="text-xs px-2 py-1 rounded-md text-slate-400 hover:text-rose-300 hover:bg-rose-500/15 border border-transparent hover:border-rose-500/30 transition-colors disabled:opacity-50"
                        >
                          {deletingId === mem.id ? "Deleting..." : "Delete"}
                        </button>
                      )}
                    </div>

                    {/* Memory Content */}
                    <p className="text-slate-100 text-sm sm:text-base font-medium leading-relaxed mb-3 break-words">
                      {mem.content}
                    </p>

                    {/* Source context if available */}
                    {mem.source && mem.source !== mem.content && (
                      <p className="text-xs text-slate-400/90 italic mb-3 bg-slate-900/40 p-2 rounded-md border border-slate-800 break-words">
                        &quot;{mem.source}&quot;
                      </p>
                    )}
                  </div>

                  <div>
                    {/* Scores Section */}
                    <div className="grid grid-cols-2 gap-3 py-3 my-2 border-t border-slate-700/40 text-xs">
                      <div>
                        <div className="flex justify-between text-slate-400 mb-1">
                          <span>Importance</span>
                          <span className="font-semibold text-slate-200">
                            {importancePercent}%
                          </span>
                        </div>
                        <div className="w-full bg-slate-700/60 rounded-full h-1.5 overflow-hidden">
                          <div
                            className="bg-teal-500 h-1.5 rounded-full"
                            style={{ width: `${importancePercent}%` }}
                          ></div>
                        </div>
                      </div>

                      <div>
                        <div className="flex justify-between text-slate-400 mb-1">
                          <span>Confidence</span>
                          <span className="font-semibold text-slate-200">
                            {confidencePercent}%
                          </span>
                        </div>
                        <div className="w-full bg-slate-700/60 rounded-full h-1.5 overflow-hidden">
                          <div
                            className="bg-indigo-500 h-1.5 rounded-full"
                            style={{ width: `${confidencePercent}%` }}
                          ></div>
                        </div>
                      </div>
                    </div>

                    {/* Timestamps Footer */}
                    <div className="pt-2 border-t border-slate-700/30 text-[11px] text-slate-400 flex flex-wrap justify-between gap-y-1">
                      <span>
                        Created:{" "}
                        <span className="text-slate-300">
                          {formatDate(mem.created_at)}
                        </span>
                      </span>
                      <span>
                        Updated:{" "}
                        <span className="text-slate-300">
                          {formatDate(mem.updated_at)}
                        </span>
                      </span>
                      {mem.last_used_at && (
                        <span className="w-full text-slate-400 pt-0.5">
                          Last used in context:{" "}
                          <span className="text-teal-300">
                            {formatDate(mem.last_used_at)}
                          </span>
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export default Memory;