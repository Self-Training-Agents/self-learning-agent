import { useState, useEffect, useRef } from "react";
import { API_ENDPOINTS, apiFetch, buildApiHeaders, parseApiError } from "./api";

const FEEDBACK_PAGE_SIZE = 50;

function mergeUniqueFeedback(existing, incoming) {
  const merged = [...existing];
  const seenIds = new Set(
    existing
      .map((item) => (item?.feedback_id ? String(item.feedback_id) : null))
      .filter(Boolean)
  );

  for (const item of incoming) {
    if (!item || typeof item !== "object") continue;
    const id = item.feedback_id ? String(item.feedback_id) : null;
    if (id) {
      if (seenIds.has(id)) continue;
      seenIds.add(id);
    }
    merged.push(item);
  }
  return merged;
}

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

function summarizeRepeatedMistakes(freqValue) {
  if (typeof freqValue === "number" && Number.isFinite(freqValue)) {
    return { total: freqValue, subtitle: "Recurring failure categories" };
  }
  if (freqValue && typeof freqValue === "object" && !Array.isArray(freqValue)) {
    const entries = Object.entries(freqValue).filter(
      ([, count]) => typeof count === "number" && Number.isFinite(count) && count > 0
    );
    const total = entries.reduce((sum, [, count]) => sum + count, 0);
    const subtitle =
      entries.length > 0
        ? entries
            .map(([cat, count]) => `${cat.replace(/_/g, " ")} (${count})`)
            .join(", ")
        : "Recurring failure categories";
    return { total, subtitle };
  }
  return { total: 0, subtitle: "Recurring failure categories" };
}

function LearningHistory({ userId = "demo_user", onUserIdChange, lockedUser = false }) {
  const [activeTab, setActiveTab] = useState("memory");
  const [inputUserId, setInputUserId] = useState(userId);
  const [prevUserId, setPrevUserId] = useState(userId);
  const [memories, setMemories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [activeFilter, setActiveFilter] = useState("all");
  const [refreshCount, setRefreshCount] = useState(0);

  // Self-Improvement State (Feedback & Behavioral Guidelines)
  const [learningHistory, setLearningHistory] = useState(null);
  const [learningLoading, setLearningLoading] = useState(true);
  const [learningError, setLearningError] = useState(null);
  const [guidanceRecords, setGuidanceRecords] = useState([]);
  const [guidanceError, setGuidanceError] = useState(null);
  const [updatingRuleId, setUpdatingRuleId] = useState(null);
  const [guidanceStatusMessage, setGuidanceStatusMessage] = useState(null);
  const [feedbackList, setFeedbackList] = useState([]);
  const [feedbackTotal, setFeedbackTotal] = useState(null);
  const [feedbackNextOffset, setFeedbackNextOffset] = useState(0);
  const [feedbackHasMore, setFeedbackHasMore] = useState(false);
  const [feedbackLoadingMore, setFeedbackLoadingMore] = useState(false);
  const [feedbackLoadMoreError, setFeedbackLoadMoreError] = useState(null);
  const [feedbackError, setFeedbackError] = useState(null);
  const [proposalFilter, setProposalFilter] = useState("all");
  const [optimizing, setOptimizing] = useState(false);
  const [optimizeMessage, setOptimizeMessage] = useState(null);

  const isMountedRef = useRef(true);
  const isTogglingGuidanceRef = useRef(false);
  const guidanceMutationVersionRef = useRef(0);
  const isLoadingFeedbackMoreRef = useRef(false);
  const feedbackRequestSeqRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  if (userId !== prevUserId) {
    setPrevUserId(userId);
    setInputUserId(userId);
    setMemories([]);
    setError(null);
    setLoadFailed(false);
    setFeedbackLoadMoreError(null);
    setLoading(true);
    setLearningLoading(true);
  }

  // ─── API Integration with Cancellation Cleanup ─────────────────────────────
  useEffect(() => {
    let ignore = false;

    async function fetchLearningData() {
      const requestGuidanceVersion = guidanceMutationVersionRef.current;
      feedbackRequestSeqRef.current += 1;
      const requestFeedbackSeq = feedbackRequestSeqRef.current;
      const [memResult, histResult, guidResult, fbResult] = await Promise.allSettled([
        apiFetch(API_ENDPOINTS.memories(userId.trim()), {
          headers: buildApiHeaders(),
        }),
        apiFetch(API_ENDPOINTS.learningHistory(), {
          headers: buildApiHeaders(),
        }),
        apiFetch(API_ENDPOINTS.learningGuidance(), {
          headers: buildApiHeaders(),
        }),
        apiFetch(API_ENDPOINTS.feedback(`?limit=${FEEDBACK_PAGE_SIZE}&offset=0`), {
          headers: buildApiHeaders(),
        }),
      ]);

      if (memResult.status === "fulfilled") {
        const response = memResult.value;
        if (!response.ok) {
          const errorDetail = await parseApiError(
            response,
            `Backend returned status ${response.status} (${response.statusText})`
          );
          if (!ignore) {
            setError(errorDetail);
            setLoadFailed(true);
            setMemories([]);
          }
        } else {
          try {
            const data = await response.json();
            if (!ignore) {
              setMemories(Array.isArray(data.memories) ? data.memories : []);
              setError(null);
              setLoadFailed(false);
            }
          } catch {
            if (!ignore) {
              setError("Failed to parse memories response.");
              setLoadFailed(true);
              setMemories([]);
            }
          }
        }
      } else if (!ignore) {
        setError("Cannot connect to the AI backend. Please make sure the backend server is running.");
        setLoadFailed(true);
        setMemories([]);
      }

      if (histResult.status === "fulfilled" && histResult.value.ok) {
        try {
          const histData = await histResult.value.json();
          if (!ignore && requestGuidanceVersion === guidanceMutationVersionRef.current) {
            setLearningHistory(histData);
            setLearningError(null);
          }
        } catch {
          if (!ignore && requestGuidanceVersion === guidanceMutationVersionRef.current) {
            setLearningError("Failed to parse learning history response.");
          }
        }
      } else if (!ignore && requestGuidanceVersion === guidanceMutationVersionRef.current) {
        const errMsg =
          histResult.status === "fulfilled"
            ? await parseApiError(
                histResult.value,
                "Unable to load behavioral self-improvement history from backend."
              )
            : "Unable to load behavioral self-improvement history from backend.";
        if (!ignore && requestGuidanceVersion === guidanceMutationVersionRef.current) {
          setLearningError(errMsg);
        }
      }

      if (guidResult.status === "fulfilled" && guidResult.value.ok) {
        try {
          const guidData = await guidResult.value.json();
          if (!ignore && requestGuidanceVersion === guidanceMutationVersionRef.current) {
            setGuidanceRecords(Array.isArray(guidData.guidance) ? guidData.guidance : []);
            setGuidanceError(null);
          }
        } catch {
          if (!ignore && requestGuidanceVersion === guidanceMutationVersionRef.current) {
            setGuidanceError("Failed to parse guidance rules response.");
          }
        }
      } else if (!ignore && requestGuidanceVersion === guidanceMutationVersionRef.current) {
        const errMsg =
          guidResult.status === "fulfilled"
            ? await parseApiError(
                guidResult.value,
                "Unable to load behavioral guidance rules from backend."
              )
            : "Unable to load behavioral guidance rules from backend.";
        if (!ignore && requestGuidanceVersion === guidanceMutationVersionRef.current) {
          setGuidanceError(errMsg);
        }
      }

      if (fbResult.status === "fulfilled" && fbResult.value.ok) {
        try {
          const fbData = await fbResult.value.json();
          if (!ignore && requestFeedbackSeq === feedbackRequestSeqRef.current) {
            const rawItems = Array.isArray(fbData.feedback) ? fbData.feedback : [];
            const deduped = mergeUniqueFeedback([], rawItems);
            const knownTotal =
              typeof fbData.total === "number" && Number.isFinite(fbData.total)
                ? fbData.total
                : null;
            setFeedbackList(deduped);
            setFeedbackTotal(knownTotal);
            setFeedbackNextOffset(rawItems.length);
            setFeedbackHasMore(
              knownTotal !== null
                ? rawItems.length > 0 && rawItems.length < knownTotal
                : rawItems.length >= FEEDBACK_PAGE_SIZE
            );
            setFeedbackError(null);
            setFeedbackLoadMoreError(null);
          }
        } catch {
          if (!ignore && requestFeedbackSeq === feedbackRequestSeqRef.current) {
            setFeedbackList([]);
            setFeedbackTotal(null);
            setFeedbackNextOffset(0);
            setFeedbackHasMore(false);
            setFeedbackError("Failed to parse feedback history response.");
          }
        }
      } else if (!ignore && requestFeedbackSeq === feedbackRequestSeqRef.current) {
        const errMsg =
          fbResult.status === "fulfilled"
            ? await parseApiError(
                fbResult.value,
                "Unable to load recorded feedback history from backend."
              )
            : "Unable to load recorded feedback history from backend.";
        if (!ignore && requestFeedbackSeq === feedbackRequestSeqRef.current) {
          setFeedbackList([]);
          setFeedbackTotal(null);
          setFeedbackNextOffset(0);
          setFeedbackHasMore(false);
          setFeedbackError(errMsg);
        }
      }

      if (!ignore) {
        setLoading(false);
        setLearningLoading(false);
      }
    }

    if (userId.trim()) {
      fetchLearningData();
    }

    return () => {
      ignore = true;
    };
  }, [userId, refreshCount]);

  const handleRunOptimization = async () => {
    setOptimizing(true);
    setOptimizeMessage(null);
    setLearningError(null);
    try {
      const res = await apiFetch(API_ENDPOINTS.learningOptimize(), {
        method: "POST",
        headers: buildApiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ limit: 10 }),
      });
      if (!res.ok) {
        throw new Error(
          await parseApiError(res, `Optimization failed with status ${res.status}`)
        );
      }
      const data = await res.json();
      setOptimizeMessage(data.message || "Optimization completed.");
      setRefreshCount((c) => c + 1);
    } catch (err) {
      setLearningError(err.message || "Failed to run self-learning optimization.");
    } finally {
      setOptimizing(false);
    }
  };

  // ─── User Actions ─────────────────────────────────────────────────────────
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
    setLearningLoading(true);
    setRefreshCount((c) => c + 1);
  };

  const handleLoadMoreFeedback = async () => {
    if (
      isLoadingFeedbackMoreRef.current ||
      feedbackLoadingMore ||
      learningLoading ||
      !feedbackHasMore
    ) {
      return;
    }

    isLoadingFeedbackMoreRef.current = true;
    const requestSeq = feedbackRequestSeqRef.current;
    setFeedbackLoadingMore(true);
    setFeedbackLoadMoreError(null);

    try {
      const res = await apiFetch(
        API_ENDPOINTS.feedback(
          `?limit=${FEEDBACK_PAGE_SIZE}&offset=${feedbackNextOffset}`
        ),
        {
          headers: buildApiHeaders(),
        }
      );
      if (!res.ok) {
        throw new Error(
          await parseApiError(
            res,
            `Failed to load more feedback (${res.status})`
          )
        );
      }

      const data = await res.json();
      if (!isMountedRef.current || requestSeq !== feedbackRequestSeqRef.current) {
        return;
      }

      const rawItems = Array.isArray(data.feedback) ? data.feedback : [];
      const knownTotal =
        typeof data.total === "number" && Number.isFinite(data.total)
          ? data.total
          : feedbackTotal;
      const nextCursor = feedbackNextOffset + rawItems.length;

      setFeedbackList((prev) => mergeUniqueFeedback(prev, rawItems));
      setFeedbackTotal(knownTotal);
      setFeedbackNextOffset(nextCursor);
      setFeedbackHasMore(
        rawItems.length === 0
          ? false
          : knownTotal !== null
          ? nextCursor < knownTotal
          : rawItems.length >= FEEDBACK_PAGE_SIZE
      );
    } catch (err) {
      if (isMountedRef.current && requestSeq === feedbackRequestSeqRef.current) {
        let errMsg = err.message || "Failed to load more feedback.";
        if (err.message && err.message.toLowerCase().includes("failed to fetch")) {
          errMsg = "Cannot connect to the AI backend to load more feedback.";
        }
        setFeedbackLoadMoreError(errMsg);
      }
    } finally {
      isLoadingFeedbackMoreRef.current = false;
      if (isMountedRef.current) {
        setFeedbackLoadingMore(false);
      }
    }
  };

  // Behavioral self-improvement derived values
  const learningUnavailable = Boolean(learningError) || !learningHistory;
  const memoryStatsUnavailable = Boolean(error) || loadFailed;
  const behaviorStats = learningHistory?.statistics || {};
  const activeGuidanceCount = guidanceRecords.filter((g) => g.is_active).length;
  const { total: repeatedMistakeCount, subtitle: repeatedMistakeSubtitle } =
    summarizeRepeatedMistakes(behaviorStats.repeated_mistake_frequency);

  const handleToggleGuidance = async (ruleId, targetActive) => {
    if (!ruleId || isTogglingGuidanceRef.current || updatingRuleId !== null) return;
    isTogglingGuidanceRef.current = true;
    setUpdatingRuleId(ruleId);
    setGuidanceError(null);
    setGuidanceStatusMessage(null);

    try {
      const res = await apiFetch(API_ENDPOINTS.updateLearningGuidance(ruleId), {
        method: "PATCH",
        headers: buildApiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ is_active: targetActive }),
      });

      if (!res.ok) {
        throw new Error(
          await parseApiError(res, `Failed to update guidance rule (${res.status})`)
        );
      }

      const data = await res.json().catch(() => null);

      guidanceMutationVersionRef.current += 1;
      const postPatchVersion = guidanceMutationVersionRef.current;

      if (isMountedRef.current) {
        if (data?.rule) {
          setGuidanceRecords((prev) =>
            prev.map((item) => (item.rule_id === ruleId ? data.rule : item))
          );
        }
        setGuidanceStatusMessage(
          data?.message ||
            `Guidance rule #${ruleId} ${targetActive ? "activated" : "deactivated"}.`
        );
      }

      const [guidRefresh, histRefresh] = await Promise.allSettled([
        apiFetch(API_ENDPOINTS.learningGuidance(), {
          headers: buildApiHeaders(),
        }),
        apiFetch(API_ENDPOINTS.learningHistory(), {
          headers: buildApiHeaders(),
        }),
      ]);

      if (
        isMountedRef.current &&
        postPatchVersion === guidanceMutationVersionRef.current
      ) {
        if (guidRefresh.status === "fulfilled" && guidRefresh.value.ok) {
          try {
            const refreshedGuid = await guidRefresh.value.json();
            if (
              isMountedRef.current &&
              postPatchVersion === guidanceMutationVersionRef.current
            ) {
              setGuidanceRecords(
                Array.isArray(refreshedGuid.guidance) ? refreshedGuid.guidance : []
              );
            }
          } catch {
            // Preserve immediate PATCH response update if refresh JSON parse fails
          }
        }
        if (histRefresh.status === "fulfilled" && histRefresh.value.ok) {
          try {
            const refreshedHist = await histRefresh.value.json();
            if (
              isMountedRef.current &&
              postPatchVersion === guidanceMutationVersionRef.current
            ) {
              setLearningHistory(refreshedHist);
            }
          } catch {
            // Preserve existing statistics if refresh JSON parse fails
          }
        }
      }
    } catch (err) {
      let errMsg = err.message || "Failed to update guidance rule.";
      if (err.message && err.message.toLowerCase().includes("failed to fetch")) {
        errMsg = "Cannot connect to the AI backend to update guidance rule.";
      }
      if (isMountedRef.current) {
        setGuidanceError(errMsg);
      }
    } finally {
      isTogglingGuidanceRef.current = false;
      if (isMountedRef.current) {
        setUpdatingRuleId(null);
      }
    }
  };
  const proposals = Array.isArray(learningHistory?.proposals)
    ? [...learningHistory.proposals].reverse()
    : [];
  const filteredProposals = proposals.filter((p) => {
    if (proposalFilter === "accepted") return p.status === "accepted";
    if (proposalFilter === "rejected") return p.status === "rejected";
    if (proposalFilter === "inconclusive") return p.status === "inconclusive";
    return true;
  });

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
    const memKey = mem.id ?? index;
    const created = parseDate(mem.created_at);
    const updated = parseDate(mem.updated_at);
    const recalled = parseDate(mem.last_used_at);

    // 1. Knowledge Acquired event (for each valid created_at)
    if (created) {
      events.push({
        id: `${memKey}-acquired`,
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
        id: `${memKey}-updated`,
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
        id: `${memKey}-recalled`,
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
          {!lockedUser && (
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
          )}

          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            title="Refresh learning history"
            aria-label="Refresh learning history"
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

      {/* Dismissible Connection Error Banner */}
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

      {/* Section Mode Toggle: Memory Learning vs Behavioral Self-Improvement */}
      <div className="flex flex-wrap items-center gap-2 mb-6 sm:mb-8 border-b border-slate-800 pb-4">
        <button
          type="button"
          onClick={() => setActiveTab("memory")}
          aria-pressed={activeTab === "memory"}
          className={`px-4 py-2 rounded-lg text-sm font-medium border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 ${
            activeTab === "memory"
              ? "bg-teal-600 text-white border-teal-500 shadow-sm"
              : "bg-slate-900 text-slate-400 border-slate-800 hover:text-white hover:bg-slate-800"
          }`}
        >
          Memory Learning ({totalAcquired})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("behavioral")}
          aria-pressed={activeTab === "behavioral"}
          className={`px-4 py-2 rounded-lg text-sm font-medium border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 ${
            activeTab === "behavioral"
              ? "bg-teal-600 text-white border-teal-500 shadow-sm"
              : "bg-slate-900 text-slate-400 border-slate-800 hover:text-white hover:bg-slate-800"
          }`}
        >
          Behavioral Self-Improvement (
          {learningLoading ? "..." : learningUnavailable ? "—" : proposals.length})
        </button>
      </div>

      {activeTab === "behavioral" ? (
        <div className="space-y-6 sm:space-y-8">
          {/* Explanatory banner distinguishing Memory Learning vs Behavioral Improvement */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="text-xs sm:text-sm text-slate-300 space-y-1">
              <p className="font-semibold text-white">
                Feedback-Driven Behavioral Optimization
              </p>
              <p className="text-slate-400">
                Unlike personal memories (which store facts about you), behavioral guidelines are proposed from negative feedback and accepted only after passing independent validation without regressions.
              </p>
            </div>
            <button
              type="button"
              onClick={handleRunOptimization}
              disabled={optimizing || learningLoading}
              className="bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors shrink-0 self-start sm:self-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
            >
              {optimizing ? "Optimizing..." : "Run Self-Learning Optimization"}
            </button>
          </div>

          {optimizeMessage && (
            <div className="rounded-xl border border-teal-500/30 bg-teal-950/30 px-4 py-3 text-xs sm:text-sm text-teal-200 flex items-center justify-between gap-3">
              <span>{optimizeMessage}</span>
              <button
                type="button"
                onClick={() => setOptimizeMessage(null)}
                className="text-teal-400 hover:text-teal-200 text-xs"
              >
                Dismiss
              </button>
            </div>
          )}

          {learningError && (
            <div className="rounded-xl border border-rose-800/60 bg-rose-950/40 px-4 py-3 text-xs sm:text-sm text-rose-200">
              <span className="font-semibold text-rose-300">Error:</span> {learningError}
            </div>
          )}

          {/* Feedback & Proposal Statistics Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
              <p className="text-slate-400 text-sm font-medium">Feedback Collected</p>
              <h2 className="text-3xl font-bold mt-2 text-white">
                {learningLoading ? "..." : learningUnavailable ? "—" : behaviorStats.total_feedback ?? 0}
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                {learningLoading
                  ? "Loading..."
                  : learningUnavailable
                  ? "Stats unavailable"
                  : `+${behaviorStats.positive_feedback ?? 0} positive / -${behaviorStats.negative_feedback ?? 0} negative`}
              </p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
              <p className="text-slate-400 text-sm font-medium">Total Proposals</p>
              <h2 className="text-3xl font-bold mt-2 text-indigo-400">
                {learningLoading ? "..." : learningUnavailable ? "—" : behaviorStats.total_proposals ?? 0}
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                {learningLoading
                  ? "Loading..."
                  : learningUnavailable
                  ? "Acceptance rate: —"
                  : `Acceptance rate: ${behaviorStats.acceptance_rate ?? 0}%`}
              </p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
              <p className="text-slate-400 text-sm font-medium">Accepted Rules</p>
              <h2 className="text-3xl font-bold mt-2 text-emerald-400">
                {learningLoading ? "..." : learningUnavailable ? "—" : behaviorStats.accepted_proposals ?? 0}
              </h2>
              <p className="text-xs text-slate-500 mt-1">Active in future prompts</p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
              <p className="text-slate-400 text-sm font-medium">Rejected Rules</p>
              <h2 className="text-3xl font-bold mt-2 text-rose-400">
                {learningLoading ? "..." : learningUnavailable ? "—" : behaviorStats.rejected_proposals ?? 0}
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                {learningLoading
                  ? "Loading..."
                  : learningUnavailable
                  ? "Inconclusive: —"
                  : `Inconclusive: ${behaviorStats.inconclusive_proposals ?? 0}`}
              </p>
            </div>
          </div>

          {/* Learning Effectiveness Metrics */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
              <p className="text-slate-400 text-sm font-medium">Before vs After Score</p>
              <h2 className="text-2xl font-bold mt-2 text-teal-400">
                {learningLoading
                  ? "..."
                  : learningUnavailable
                  ? "—"
                  : `${behaviorStats.before_learning_avg_score ?? 0}% → ${behaviorStats.after_learning_avg_score ?? 0}%`}
              </h2>
              <p className="text-xs text-slate-500 mt-1">Mean across validated proposals</p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
              <p className="text-slate-400 text-sm font-medium">Behavioral Consistency</p>
              <h2 className="text-2xl font-bold mt-2 text-white">
                {learningLoading
                  ? "..."
                  : learningUnavailable || behaviorStats.behavioral_consistency == null
                  ? "—"
                  : `${behaviorStats.behavioral_consistency}%`}
              </h2>
              <p className="text-xs text-slate-500 mt-1">Case pass rate after learning</p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
              <p className="text-slate-400 text-sm font-medium">Retention Rate</p>
              <h2 className="text-2xl font-bold mt-2 text-emerald-400">
                {learningLoading
                  ? "..."
                  : learningUnavailable || behaviorStats.improvement_retention_rate == null
                  ? "—"
                  : `${behaviorStats.improvement_retention_rate}%`}
              </h2>
              <p className="text-xs text-slate-500 mt-1">Accepted rules remaining active</p>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
              <p className="text-slate-400 text-sm font-medium">Repeated Mistakes</p>
              <h2 className="text-2xl font-bold mt-2 text-amber-400">
                {learningLoading ? "..." : learningUnavailable ? "—" : repeatedMistakeCount}
              </h2>
              <p className="text-xs text-slate-500 mt-1 break-words">
                {learningLoading
                  ? "Loading..."
                  : learningUnavailable
                  ? "Stats unavailable"
                  : repeatedMistakeSubtitle}
              </p>
            </div>
          </div>

          {/* Active Behavioral Guidelines Management */}
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-lg font-semibold">Behavioral Guidelines Control</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Validated rules from accepted proposals. Only active rules are injected into future prompts.
                </p>
              </div>
              {!learningLoading && guidanceRecords.length > 0 && (
                <span className="text-xs px-2.5 py-1 rounded-full bg-slate-800 border border-slate-700 text-slate-300 font-medium">
                  {activeGuidanceCount} active / {guidanceRecords.length} total
                </span>
              )}
            </div>

            {guidanceStatusMessage && (
              <div className="mb-4 rounded-lg border border-teal-500/30 bg-teal-950/30 px-3.5 py-2.5 text-xs text-teal-200 flex items-center justify-between gap-3">
                <span>{guidanceStatusMessage}</span>
                <button
                  type="button"
                  onClick={() => setGuidanceStatusMessage(null)}
                  className="text-teal-400 hover:text-teal-200 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 rounded px-1"
                >
                  Dismiss
                </button>
              </div>
            )}

            {guidanceError && (
              <div
                role="alert"
                className="mb-4 rounded-lg border border-rose-800/60 bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-200 flex items-center justify-between gap-3"
              >
                <div>
                  <span className="font-semibold text-rose-300">Guidance Update Error:</span>{" "}
                  {guidanceError}
                </div>
                <button
                  type="button"
                  onClick={() => setGuidanceError(null)}
                  className="text-rose-400 hover:text-rose-200 text-xs shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 rounded px-1"
                >
                  Dismiss
                </button>
              </div>
            )}

            {learningLoading ? (
              <div className="h-16 bg-slate-800/50 rounded-lg animate-pulse" />
            ) : guidanceRecords.length === 0 ? (
              <div className="rounded-lg bg-slate-800/40 border border-dashed border-slate-700 p-6 text-center text-xs sm:text-sm text-slate-400">
                No behavioral guidance rules recorded yet. Negative feedback followed by validation will populate accepted rules here.
              </div>
            ) : (
              <ul className="space-y-3">
                {guidanceRecords.map((rule) => {
                  const isRuleUpdating = updatingRuleId === rule.rule_id;
                  return (
                    <li
                      key={rule.rule_id}
                      className={`rounded-lg bg-slate-800/70 border p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                        rule.is_active
                          ? "border-emerald-500/30"
                          : "border-slate-700/70 opacity-85"
                      }`}
                    >
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full font-semibold border ${
                              rule.is_active
                                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                                : "bg-slate-700/60 text-slate-300 border-slate-600"
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                rule.is_active ? "bg-emerald-400" : "bg-slate-400"
                              }`}
                            />
                            {rule.is_active ? "Active" : "Inactive"}
                          </span>

                          <span className="font-mono text-slate-400">
                            Rule #{rule.rule_id}
                          </span>

                          {rule.failure_category && (
                            <span className="px-2 py-0.5 rounded bg-slate-900/70 text-slate-300 border border-slate-700/70 font-mono">
                              {rule.failure_category}
                            </span>
                          )}

                          {rule.created_at && (
                            <span className="text-slate-400">
                              {formatDate(parseDate(rule.created_at))}
                            </span>
                          )}
                        </div>

                        <p className="text-sm text-slate-100 leading-relaxed break-words">
                          {rule.rule_text}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={
                          rule.is_active
                            ? () => handleToggleGuidance(rule.rule_id, false)
                            : () => handleToggleGuidance(rule.rule_id, true)
                        }
                        disabled={updatingRuleId !== null}
                        aria-label={`${rule.is_active ? "Deactivate" : "Activate"} rule ${rule.rule_id}`}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors shrink-0 self-start sm:self-center disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900 ${
                          rule.is_active
                            ? "bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border-rose-500/30 focus-visible:ring-rose-500"
                            : "bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border-emerald-500/30 focus-visible:ring-emerald-500"
                        }`}
                      >
                        {isRuleUpdating
                          ? "Updating..."
                          : rule.is_active
                          ? "Deactivate"
                          : "Activate"}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Proposals & Validation Timeline */}
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
              <div>
                <h2 className="text-xl font-semibold">Improvement Proposals Audit Log</h2>
                <p className="text-xs text-slate-400 mt-1">
                  Chronological history of accepted and rejected improvement proposals with validation evidence
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {[
                  { id: "all", label: `All (${proposals.length})` },
                  { id: "accepted", label: `Accepted (${behaviorStats.accepted_proposals ?? 0})` },
                  { id: "inconclusive", label: `Inconclusive (${behaviorStats.inconclusive_proposals ?? 0})` },
                  { id: "rejected", label: `Rejected (${behaviorStats.rejected_proposals ?? 0})` },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={proposalFilter === f.id}
                    onClick={() => setProposalFilter(f.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900 ${
                      proposalFilter === f.id
                        ? "bg-teal-600 text-white border-teal-500 shadow-sm"
                        : "bg-slate-800 text-slate-400 border-slate-700 hover:text-white hover:bg-slate-700/60"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {learningLoading ? (
              <div className="h-24 bg-slate-800/50 rounded-lg animate-pulse" />
            ) : filteredProposals.length === 0 ? (
              <div className="rounded-lg bg-slate-800/40 border border-dashed border-slate-700 p-8 text-center text-sm text-slate-400">
                No improvement proposals recorded under this filter yet.
              </div>
            ) : (
              <div className="space-y-4">
                {filteredProposals.map((p) => {
                  const val = p.validation_results || {};
                  const isAccepted = p.status === "accepted";
                  const isInconclusive = p.status === "inconclusive";
                  return (
                    <div
                      key={p.proposal_id}
                      className={`rounded-xl bg-slate-800/70 border p-4 sm:p-5 space-y-3 ${
                        isAccepted
                          ? "border-emerald-500/30"
                          : isInconclusive
                          ? "border-amber-500/30"
                          : "border-rose-500/30"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`text-xs px-2.5 py-0.5 rounded-full font-semibold border capitalize ${
                              isAccepted
                                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                                : isInconclusive
                                ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                                : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                            }`}
                          >
                            {p.status}
                          </span>
                          <span className="text-xs text-slate-400 font-mono">
                            Feedback refs: {(p.feedback_ids || []).length}
                          </span>
                        </div>
                        <span className="text-xs text-slate-400">
                          {formatDate(parseDate(p.timestamp))}
                        </span>
                      </div>

                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                          Proposed Rule
                        </p>
                        <p className="text-sm sm:text-base font-medium text-white mt-0.5">
                          {p.proposed_rule}
                        </p>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                        <div className="bg-slate-900/60 p-3 rounded-lg border border-slate-800">
                          <p className="text-slate-400 font-semibold mb-1">Diagnosed Weakness</p>
                          <p className="text-slate-200">{p.target_weakness}</p>
                        </div>
                        <div className="bg-slate-900/60 p-3 rounded-lg border border-slate-800">
                          <p className="text-slate-400 font-semibold mb-1">Validation Metrics</p>
                          <p className="text-slate-200">
                            Baseline: <span className="font-semibold">{val.baseline_score ?? "—"}%</span> | Candidate:{" "}
                            <span className="font-semibold">{val.candidate_score ?? "—"}%</span> | Delta:{" "}
                            <span className={val.improvement > 0 ? "text-emerald-400 font-semibold" : "text-rose-400 font-semibold"}>
                              {typeof val.improvement === "number" ? `${val.improvement >= 0 ? "+" : ""}${val.improvement} pp` : "—"}
                            </span>
                          </p>
                          <p className="text-slate-400 mt-1">
                            Passed {val.passed_cases ?? 0} / {val.total_cases ?? 0} independent cases
                          </p>
                        </div>
                      </div>

                      {p.rejection_reason && (
                        <div className="rounded-lg bg-rose-950/30 border border-rose-800/40 px-3 py-2 text-xs text-rose-300">
                          <span className="font-semibold">Rejection Reason:</span> {p.rejection_reason}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Recorded User Feedback History */}
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-xl font-semibold">User Feedback History</h2>
                <p className="text-xs text-slate-400 mt-1">
                  {learningLoading
                    ? "Loading feedback entries..."
                    : feedbackTotal !== null
                    ? `Showing ${feedbackList.length} of ${feedbackTotal} total entries used to diagnose weaknesses`
                    : `Showing ${feedbackList.length} fetched entries (total count unavailable)`}
                </p>
              </div>
            </div>

            {feedbackError ? (
              <div className="rounded-lg bg-rose-950/30 border border-rose-800/40 p-4 text-xs text-rose-300">
                {feedbackError}
              </div>
            ) : learningLoading ? (
              <div className="h-24 bg-slate-800/50 rounded-lg animate-pulse" />
            ) : feedbackList.length === 0 ? (
              <div className="rounded-lg bg-slate-800/40 border border-dashed border-slate-700 p-8 text-center text-sm text-slate-400">
                No user feedback entries recorded yet. Rate assistant messages in Chat to log feedback.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="space-y-3">
                  {feedbackList.map((fb, idx) => {
                    const isPos = fb.rating === "positive";
                    const isNeg = fb.rating === "negative";
                    return (
                      <div
                        key={fb.feedback_id ?? `fb-${idx}`}
                        className="rounded-xl bg-slate-800/60 border border-slate-700/60 p-4 text-xs space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`px-2 py-0.5 rounded-full font-semibold border capitalize ${
                                isPos
                                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                                  : isNeg
                                  ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                                  : "bg-slate-700 text-slate-300 border-slate-600"
                              }`}
                            >
                              {fb.rating}
                            </span>
                            {fb.failure_category && (
                              <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-mono">
                                {fb.failure_category}
                              </span>
                            )}
                            <span className="text-slate-400 font-mono">
                              user: {fb.user_id}
                            </span>
                          </div>
                          <span className="text-slate-400">
                            {formatDate(parseDate(fb.timestamp))}
                          </span>
                        </div>
                        <p className="text-slate-200">
                          <span className="text-slate-400 font-semibold">Query:</span> {fb.query}
                        </p>
                        {fb.comment && (
                          <p className="text-slate-300 italic">
                            <span className="text-slate-400 not-italic font-semibold">Comment:</span> {fb.comment}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>

                {feedbackLoadMoreError && (
                  <div
                    role="alert"
                    className="rounded-lg bg-rose-950/30 border border-rose-800/40 px-3.5 py-2.5 text-xs text-rose-300 flex items-center justify-between gap-3"
                  >
                    <span>{feedbackLoadMoreError}</span>
                    <button
                      type="button"
                      onClick={() => setFeedbackLoadMoreError(null)}
                      aria-label="Dismiss feedback pagination error"
                      className="text-rose-400 hover:text-rose-200 text-xs shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 rounded px-1"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {feedbackHasMore && (
                  <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800">
                    <span className="text-xs text-slate-400">
                      {feedbackTotal !== null
                        ? `${Math.max(0, feedbackTotal - feedbackList.length)} more entry(s) available`
                        : "More entries may be available"}
                    </span>
                    <button
                      type="button"
                      onClick={handleLoadMoreFeedback}
                      disabled={feedbackLoadingMore}
                      className="px-4 py-2 rounded-lg text-xs sm:text-sm font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
                    >
                      {feedbackLoadingMore ? "Loading more..." : "Load More Feedback"}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
      {/* Learning Statistics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6 mb-8">
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
          <p className="text-slate-400 text-sm font-medium">Knowledge Acquired</p>
          <h2 className="text-3xl font-bold mt-2 text-white">
            {loading ? "..." : memoryStatsUnavailable ? "—" : totalAcquired}
          </h2>
          <p className="text-xs text-slate-500 mt-1">Total learned facts</p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
          <p className="text-slate-400 text-sm font-medium">Knowledge Updated</p>
          <h2 className="text-3xl font-bold mt-2 text-indigo-400">
            {loading ? "..." : memoryStatsUnavailable ? "—" : totalUpdated}
          </h2>
          <p className="text-xs text-slate-500 mt-1">Refined after creation</p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
          <p className="text-slate-400 text-sm font-medium">Knowledge Recalled</p>
          <h2 className="text-3xl font-bold mt-2 text-amber-400">
            {loading ? "..." : memoryStatsUnavailable ? "—" : totalRecalled}
          </h2>
          <p className="text-xs text-slate-500 mt-1">Retrieved in conversation</p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
          <p className="text-slate-400 text-sm font-medium">Utilization Rate</p>
          <h2 className="text-3xl font-bold mt-2 text-teal-400">
            {loading ? "..." : memoryStatsUnavailable ? "—" : `${utilizationRate}%`}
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

        {/* Loading Skeleton */}
        {loading ? (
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
        ) : error || loadFailed ? (
          /* Error State: Backend failed to respond */
          <div className="rounded-lg bg-rose-950/20 border border-rose-800/40 p-8 text-center my-4">
            <p className="text-rose-200 font-medium">
              Unable to load learning history for &quot;{userId}&quot;.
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
          /* Empty State: No memories stored */
          <div className="rounded-lg bg-slate-800/40 border border-dashed border-slate-700 p-8 text-center my-4">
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
              className="mt-3 text-xs font-semibold text-teal-400 hover:text-teal-300 px-3 py-1.5 rounded-lg bg-teal-500/10 border border-teal-500/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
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
        </>
      )}
    </div>
  );
}

export default LearningHistory;