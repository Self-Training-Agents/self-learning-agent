import { useState, useEffect, useRef } from "react";
import { API_ENDPOINTS, apiFetch, buildApiHeaders, parseApiError } from "./api";

const MEMORIES_PAGE_SIZE = 20;
const ALLOWED_INGEST_EXTENSIONS = [".txt", ".md", ".docx", ".pdf"];

function validateServerIngestPath(rawPath) {
  const trimmed = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!trimmed) {
    return "Please enter a server-side document path.";
  }
  if (trimmed.length > 1024) {
    return "Document path exceeds maximum length of 1024 characters.";
  }
  const segments = trimmed.split(/[\\/]+/);
  if (segments.some((seg) => seg === "..")) {
    return "Parent directory traversal ('..') is not allowed.";
  }
  const filename = segments[segments.length - 1] || "";
  const lastDot = filename.lastIndexOf(".");
  const ext = lastDot >= 0 ? filename.slice(lastDot).toLowerCase() : "";
  if (!ALLOWED_INGEST_EXTENSIONS.includes(ext)) {
    return `Unsupported file format${ext ? ` '${ext}'` : ""}. Allowed formats: ${ALLOWED_INGEST_EXTENSIONS.join(", ")}.`;
  }
  return null;
}

function deduplicateMemories(items) {
  if (!Array.isArray(items)) return [];
  const seenIds = new Set();
  const result = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    if (item.id !== undefined && item.id !== null) {
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
    }
    result.push(item);
  }
  return result;
}

const CATEGORIES = [
  { id: "all", label: "All" },
  { id: "preference", label: "Preference" },
  { id: "interest", label: "Interest" },
  { id: "goal", label: "Goal" },
  { id: "skill", label: "Skill" },
  { id: "habit", label: "Habit" },
  { id: "personal_context", label: "Personal Context" },
];

function Memory({ userId = "demo_user", onUserIdChange, lockedUser = false }) {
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
  const [currentPage, setCurrentPage] = useState(1);
  const [apiTotalCount, setApiTotalCount] = useState(null);
  const [ingestPath, setIngestPath] = useState("");
  const [ingesting, setIngesting] = useState(false);
  const [ingestResult, setIngestResult] = useState(null);
  const [ingestError, setIngestError] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [documentsTotalCount, setDocumentsTotalCount] = useState(null);
  const [documentsLoading, setDocumentsLoading] = useState(true);
  const [documentsRefreshing, setDocumentsRefreshing] = useState(false);
  const [documentsError, setDocumentsError] = useState(null);
  const [documentsRefreshCount, setDocumentsRefreshCount] = useState(0);
  const [documentToDelete, setDocumentToDelete] = useState(null);
  const [deletingFilename, setDeletingFilename] = useState(null);
  const [documentDeleteError, setDocumentDeleteError] = useState(null);
  const [documentDeleteSuccess, setDocumentDeleteSuccess] = useState(null);

  const activeUserRef = useRef(userId);
  const ingestingRef = useRef(false);
  const deletingDocumentRef = useRef(false);
  const deleteDialogRef = useRef(null);
  const cancelDocumentDeleteRef = useRef(null);
  const documentsHeadingRef = useRef(null);
  const previouslyFocusedElementRef = useRef(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    activeUserRef.current = userId;
  }, [userId]);

  if (userId !== prevUserId) {
    setPrevUserId(userId);
    setInputUserId(userId);
    setLoading(true);
    setMemories([]);
    setApiTotalCount(null);
    setError(null);
    setLoadFailed(false);
    setDeletingId(null);
    setCurrentPage(1);
  }

  useEffect(() => {
    let ignore = false;

    async function loadData() {
      try {
        const response = await apiFetch(
          API_ENDPOINTS.memories(userId.trim()),
          {
            headers: buildApiHeaders(),
          }
        );

        if (!response.ok) {
          const errorDetail = await parseApiError(
            response,
            `Backend returned status ${response.status} (${response.statusText})`
          );
          throw new Error(errorDetail);
        }

        const data = await response.json();
        if (!ignore) {
          const deduped = deduplicateMemories(data.memories);
          setMemories(deduped);
          setApiTotalCount(
            typeof data.count === "number" && Number.isFinite(data.count)
              ? data.count
              : null
          );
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
          setApiTotalCount(null);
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

  useEffect(() => {
    let ignore = false;

    async function loadDocuments() {
      try {
        const response = await apiFetch(API_ENDPOINTS.documents(), {
          headers: buildApiHeaders(),
        });

        if (!response.ok) {
          const errorDetail = await parseApiError(
            response,
            `Backend returned status ${response.status} (${response.statusText})`
          );
          const err = new Error(errorDetail);
          err.status = response.status;
          throw err;
        }

        const data = await response.json();
        if (!ignore) {
          const list = Array.isArray(data?.documents) ? data.documents : [];
          setDocuments(list);
          setDocumentsTotalCount(
            typeof data?.count === "number" && Number.isFinite(data.count)
              ? data.count
              : null
          );
          setDocumentsError(null);
        }
      } catch (err) {
        if (!ignore) {
          console.error("Documents fetch error:", err);
          let errorMessage =
            err?.message || "Failed to load indexed documents.";
          if (errorMessage.toLowerCase().includes("failed to fetch")) {
            errorMessage =
              "Cannot connect to the AI backend. Please verify the backend server is running.";
          } else if (err?.status === 401) {
            errorMessage = `Unauthorized (401): ${errorMessage}`;
          }
          setDocumentsError(errorMessage);
          setDocuments([]);
          setDocumentsTotalCount(null);
        }
      } finally {
        if (!ignore) {
          setDocumentsLoading(false);
          setDocumentsRefreshing(false);
        }
      }
    }

    loadDocuments();

    return () => {
      ignore = true;
    };
  }, [documentsRefreshCount]);

  const isDeleteModalOpen = Boolean(documentToDelete);

  useEffect(() => {
    if (isDeleteModalOpen) {
      previouslyFocusedElementRef.current = document.activeElement;
      cancelDocumentDeleteRef.current?.focus();
    } else if (previouslyFocusedElementRef.current) {
      const prevEl = previouslyFocusedElementRef.current;
      previouslyFocusedElementRef.current = null;
      if (
        prevEl.isConnected &&
        typeof prevEl.focus === "function" &&
        !prevEl.disabled
      ) {
        prevEl.focus();
      } else {
        documentsHeadingRef.current?.focus();
      }
    }
  }, [isDeleteModalOpen]);

  useEffect(() => {
    if (!isDeleteModalOpen) return;

    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        if (!deletingDocumentRef.current && deletingFilename === null) {
          setDocumentToDelete(null);
        }
        return;
      }

      if (e.key === "Tab" && deleteDialogRef.current) {
        const focusableElements = Array.from(
          deleteDialogRef.current.querySelectorAll(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusableElements.length === 0) return;

        const firstElement = focusableElements[0];
        const lastElement = focusableElements[focusableElements.length - 1];

        if (!focusableElements.includes(document.activeElement)) {
          e.preventDefault();
          firstElement.focus();
          return;
        }

        if (e.shiftKey) {
          if (document.activeElement === firstElement) {
            e.preventDefault();
            lastElement.focus();
          }
        } else if (document.activeElement === lastElement) {
          e.preventDefault();
          firstElement.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isDeleteModalOpen, deletingFilename]);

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
    const targetUser = userId.trim();
    setDeletingId(mem.id);
    setError(null);
    try {
      const res = await apiFetch(
        API_ENDPOINTS.deleteMemory(targetUser, mem.id),
        {
          method: "DELETE",
          headers: buildApiHeaders(),
        }
      );
      if (activeUserRef.current.trim() !== targetUser) return;
      if (!res.ok) {
        const detail = await parseApiError(
          res,
          `Failed to delete memory (${res.status})`
        );
        throw new Error(detail);
      }
      setMemories((prev) => prev.filter((item) => item.id !== mem.id));
      setApiTotalCount((prevCount) =>
        typeof prevCount === "number" ? Math.max(0, prevCount - 1) : null
      );
    } catch (err) {
      if (activeUserRef.current.trim() !== targetUser) return;
      setError(err.message || "Failed to delete memory.");
    } finally {
      if (activeUserRef.current.trim() === targetUser) {
        setDeletingId(null);
      }
    }
  };

  const handleIngestDocument = async (e) => {
    if (e) e.preventDefault();
    if (ingestingRef.current || ingesting) return;

    const validationError = validateServerIngestPath(ingestPath);
    if (validationError) {
      setIngestError(validationError);
      setIngestResult(null);
      return;
    }

    const targetPath = ingestPath.trim();
    ingestingRef.current = true;
    setIngesting(true);
    setIngestError(null);
    setIngestResult(null);
    setDocumentDeleteSuccess(null);

    try {
      const res = await apiFetch(API_ENDPOINTS.ingest(), {
        method: "POST",
        headers: buildApiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ file_path: targetPath }),
      });

      if (!isMountedRef.current) return;

      if (!res.ok) {
        const detail = await parseApiError(
          res,
          `Document ingestion failed (${res.status})`
        );
        throw new Error(detail);
      }

      const data = await res.json();
      if (!isMountedRef.current) return;

      if (data?.success === false) {
        setIngestError(
          data.message ||
            "Failed to ingest document. Verify file content and model configuration."
        );
        setIngestResult(null);
        return;
      }

      setIngestResult({
        success: true,
        message: data?.message || "Document ingested successfully.",
        submittedPath: targetPath,
      });
      setIngestPath("");
      if (documentsError) {
        setDocumentsError(null);
        setDocumentsLoading(true);
      } else {
        setDocumentsRefreshing(true);
      }
      setDocumentsRefreshCount((c) => c + 1);
    } catch (err) {
      if (isMountedRef.current) {
        let msg = err?.message || "Failed to ingest document.";
        if (msg.toLowerCase().includes("failed to fetch")) {
          msg =
            "Cannot connect to the AI backend. Please verify the backend server is running.";
        }
        setIngestError(msg);
      }
    } finally {
      ingestingRef.current = false;
      if (isMountedRef.current) {
        setIngesting(false);
      }
    }
  };

  const handleClearIngest = () => {
    if (ingesting) return;
    setIngestPath("");
    setIngestError(null);
    setIngestResult(null);
  };

  const handleRefreshDocuments = () => {
    if (
      documentsLoading ||
      documentsRefreshing ||
      deletingDocumentRef.current ||
      deletingFilename !== null
    ) {
      return;
    }
    const hadError = Boolean(documentsError);
    setDocumentsError(null);
    setDocumentDeleteError(null);
    setDocumentDeleteSuccess(null);
    if (hadError) {
      setDocumentsLoading(true);
    } else {
      setDocumentsRefreshing(true);
    }
    setDocumentsRefreshCount((c) => c + 1);
  };

  const handleRequestDeleteDocument = (doc) => {
    const targetName =
      typeof doc?.filename === "string" ? doc.filename.trim() : "";
    if (!targetName || deletingDocumentRef.current || deletingFilename !== null) {
      return;
    }
    setDocumentDeleteError(null);
    setDocumentDeleteSuccess(null);
    setDocumentToDelete({ ...doc, filename: targetName });
  };

  const handleCancelDeleteDocument = () => {
    if (deletingDocumentRef.current || deletingFilename !== null) return;
    setDocumentToDelete(null);
  };

  const handleConfirmDeleteDocument = async () => {
    const targetName =
      typeof documentToDelete?.filename === "string"
        ? documentToDelete.filename.trim()
        : "";
    if (!targetName || deletingDocumentRef.current || deletingFilename !== null) {
      return;
    }

    deletingDocumentRef.current = true;
    setDeletingFilename(targetName);
    setDocumentDeleteError(null);
    setDocumentDeleteSuccess(null);

    try {
      const res = await apiFetch(API_ENDPOINTS.deleteDocument(targetName), {
        method: "DELETE",
        headers: buildApiHeaders(),
      });

      if (!isMountedRef.current) return;

      if (!res.ok) {
        const detail = await parseApiError(
          res,
          `Failed to delete document (${res.status})`
        );
        const err = new Error(detail);
        err.status = res.status;
        throw err;
      }

      setDocumentToDelete(null);
      setDocumentDeleteSuccess(
        `Removed "${targetName}" from indexed documents.`
      );
      setDocuments((prev) => prev.filter((doc) => doc?.filename !== targetName));
      setDocumentsTotalCount((prevCount) =>
        typeof prevCount === "number" ? Math.max(0, prevCount - 1) : null
      );
      setDocumentsRefreshing(true);
      setDocumentsRefreshCount((c) => c + 1);
    } catch (err) {
      if (!isMountedRef.current) return;
      setDocumentToDelete(null);
      let errorMessage = err?.message || `Failed to delete "${targetName}".`;
      if (errorMessage.toLowerCase().includes("failed to fetch")) {
        errorMessage =
          "Cannot connect to the AI backend. Please verify the backend server is running.";
      } else if (err?.status === 401) {
        errorMessage = `Unauthorized (401): ${errorMessage}`;
      } else if (err?.status === 404) {
        errorMessage = `Document not found (404): ${errorMessage}`;
      }
      setDocumentDeleteError(errorMessage);
    } finally {
      deletingDocumentRef.current = false;
      if (isMountedRef.current) {
        setDeletingFilename(null);
      }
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
  const totalMemories =
    apiTotalCount !== null ? Math.max(apiTotalCount, memories.length) : memories.length;
  const hasPartialFetch = apiTotalCount !== null && apiTotalCount > memories.length;
  const totalDocuments =
    documentsTotalCount !== null
      ? Math.max(documentsTotalCount, documents.length)
      : documents.length;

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

  // ─── Client-Side Pagination over Filtered Results ─────────────────────────
  const totalFiltered = filteredMemories.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / MEMORIES_PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * MEMORIES_PAGE_SIZE;
  const endIndex = Math.min(startIndex + MEMORIES_PAGE_SIZE, totalFiltered);
  const paginatedMemories = filteredMemories.slice(startIndex, endIndex);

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
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setCurrentPage(1);
            }}
            placeholder="Search memories by content, scope, keyword, or source..."
            aria-label="Search memories"
            className={`w-full bg-slate-800 border border-slate-700 rounded-lg pl-10 py-2.5 text-sm sm:text-base text-white placeholder-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:border-transparent transition-colors ${
              searchQuery ? "pr-14" : "pr-4"
            }`}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setCurrentPage(1);
              }}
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
                onClick={() => {
                  setSelectedCategory(cat.id);
                  setCurrentPage(1);
                }}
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
      <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 mb-8">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h2 className="text-xl font-semibold">Stored Memories</h2>
          <span className="text-xs text-slate-400">
            {hasPartialFetch
              ? `Showing ${filteredMemories.length} of ${memories.length} loaded (${totalMemories} total)`
              : `Showing ${filteredMemories.length} of ${totalMemories}`}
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
        ) : loadFailed ? (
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
                setCurrentPage(1);
              }}
              className="mt-4 text-xs font-semibold text-teal-400 hover:text-teal-300 px-3 py-1.5 rounded-lg bg-teal-500/10 border border-teal-500/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              Clear filters
            </button>
          </div>
        ) : (
          /* Grid of Memory Cards */
          <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {paginatedMemories.map((mem, index) => {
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
                  key={mem.id ?? index}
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

          {totalPages > 1 && (
            <nav
              aria-label="Memory pagination"
              className="mt-6 pt-4 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm"
            >
              <span className="text-slate-400">
                Page <span className="font-semibold text-slate-200">{safePage}</span> of{" "}
                <span className="font-semibold text-slate-200">{totalPages}</span>{" "}
                <span className="text-slate-500">
                  ({startIndex + 1}–{endIndex} of {totalFiltered})
                </span>
              </span>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCurrentPage(Math.max(1, safePage - 1))}
                  disabled={safePage <= 1}
                  aria-label="Previous memories page"
                  className="px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
                >
                  Previous
                </button>
                <button
                  type="button"
                  onClick={() => setCurrentPage(Math.min(totalPages, safePage + 1))}
                  disabled={safePage >= totalPages}
                  aria-label="Next memories page"
                  className="px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
                >
                  Next
                </button>
              </div>
            </nav>
          )}
          </>
        )}
      </div>

      {/* Knowledge Document Ingestion (RAG - Server-Side Path) */}
      <section
        aria-label="Knowledge Document Ingestion"
        className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-6 space-y-4 mb-8"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg sm:text-xl font-semibold text-white">
              Knowledge Document Ingestion (RAG)
            </h2>
            <span className="text-[11px] px-2.5 py-0.5 rounded-full font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30">
              Server-Side Path Only
            </span>
          </div>
        </div>

        <div className="rounded-lg bg-slate-800/50 border border-slate-700/70 p-3 text-xs text-slate-300 space-y-1.5 leading-relaxed">
          <p>
            The backend <code className="text-teal-300 bg-slate-900 px-1 py-0.5 rounded">POST /ingest</code> endpoint indexes an existing document from a{" "}
            <strong className="text-white">server-side file path</strong> on the backend host into the SQLite RAG vector store.
          </p>
          <p className="text-slate-400">
            Supported formats:{" "}
            <span className="font-mono text-slate-200">.txt, .md, .docx, .pdf</span>{" "}
            (non-empty, up to 10 MB default; requires Gemini embeddings). Direct browser file uploads are not enabled; manage indexed documents below.
          </p>
        </div>

        <form onSubmit={handleIngestDocument} className="space-y-3" noValidate>
          <div>
            <label
              htmlFor="rag-ingest-path"
              className="block text-xs sm:text-sm font-medium text-slate-200 mb-1.5"
            >
              Server-Side Document Path
            </label>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                id="rag-ingest-path"
                type="text"
                value={ingestPath}
                onChange={(e) => {
                  setIngestPath(e.target.value);
                  if (ingestError) setIngestError(null);
                }}
                disabled={ingesting}
                placeholder="e.g., documents/notes.md"
                aria-describedby="rag-ingest-help"
                className="flex-1 min-w-0 bg-slate-800 border border-slate-700 rounded-lg px-3.5 py-2 text-xs sm:text-sm text-white placeholder-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:border-transparent disabled:opacity-60"
              />
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="submit"
                  disabled={ingesting || !ingestPath.trim()}
                  className="bg-teal-600 hover:bg-teal-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed text-white text-xs sm:text-sm font-semibold px-4 py-2 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
                >
                  {ingesting ? "Ingesting..." : "Ingest Document"}
                </button>
                <button
                  type="button"
                  onClick={handleClearIngest}
                  disabled={ingesting || (!ingestPath && !ingestError && !ingestResult)}
                  aria-label="Clear document path"
                  className="bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed border border-slate-700 text-slate-200 text-xs sm:text-sm font-medium px-3 py-2 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
                >
                  Clear
                </button>
              </div>
            </div>
            <p id="rag-ingest-help" className="text-[11px] text-slate-500 mt-1.5">
              Path is validated by the backend against allowed extensions, size limits, and any server-configured directory restrictions.
            </p>
          </div>
        </form>

        {ingestError && (
          <div
            role="alert"
            className="rounded-lg bg-rose-950/30 border border-rose-800/40 px-3.5 py-2.5 text-xs text-rose-300"
          >
            {ingestError}
          </div>
        )}

        {ingestResult?.success && (
          <div
            role="status"
            className="rounded-lg bg-emerald-950/30 border border-emerald-500/30 px-3.5 py-2.5 text-xs text-emerald-200 space-y-1"
          >
            <p className="font-semibold">{ingestResult.message}</p>
            <p className="text-emerald-300/80 font-mono break-all">
              Submitted path: {ingestResult.submittedPath}
            </p>
          </div>
        )}
      </section>

      {/* Indexed Knowledge Documents (RAG) */}
      <section
        aria-label="Indexed Knowledge Documents"
        className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <h2
              ref={documentsHeadingRef}
              tabIndex={-1}
              className="text-lg sm:text-xl font-semibold text-white focus:outline-none"
            >
              Indexed Knowledge Documents
            </h2>
            <span className="text-xs px-2.5 py-0.5 rounded-full font-medium bg-slate-800 text-slate-300 border border-slate-700">
              {documentsLoading
                ? "Loading..."
                : `${totalDocuments} ${totalDocuments === 1 ? "document" : "documents"}`}
            </span>
            {documentsRefreshing && !documentsLoading && (
              <span className="text-xs text-teal-300 font-medium">
                Refreshing...
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={handleRefreshDocuments}
            disabled={
              documentsLoading ||
              documentsRefreshing ||
              deletingFilename !== null
            }
            aria-label="Refresh indexed documents"
            title="Refresh indexed documents"
            className="bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 border border-slate-700 px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium flex items-center gap-2 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
          >
            <svg
              className={`w-3.5 h-3.5 ${
                documentsLoading || documentsRefreshing ? "animate-spin" : ""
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
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
            <span>Refresh</span>
          </button>
        </div>

        {documentDeleteError && (
          <div
            role="alert"
            className="rounded-lg bg-rose-950/30 border border-rose-800/50 px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs text-rose-200"
          >
            <span>{documentDeleteError}</span>
            <button
              type="button"
              onClick={() => setDocumentDeleteError(null)}
              aria-label="Dismiss document delete error"
              className="text-rose-400 hover:text-rose-200 text-xs px-2 py-0.5 rounded hover:bg-rose-900/50 transition-colors shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {documentDeleteSuccess && (
          <div
            role="status"
            className="rounded-lg bg-emerald-950/30 border border-emerald-500/30 px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs text-emerald-200"
          >
            <span>{documentDeleteSuccess}</span>
            <button
              type="button"
              onClick={() => setDocumentDeleteSuccess(null)}
              aria-label="Dismiss document status"
              className="text-emerald-400 hover:text-emerald-200 text-xs px-2 py-0.5 rounded hover:bg-emerald-900/40 transition-colors shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {documentsLoading ? (
          <div
            aria-busy="true"
            aria-label="Loading indexed documents"
            className="space-y-3"
          >
            <p className="text-xs text-slate-400">
              Loading indexed documents...
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {[1, 2].map((n) => (
                <div
                  key={n}
                  className="rounded-lg bg-slate-800/60 border border-slate-700/50 p-4 animate-pulse space-y-2.5"
                >
                  <div className="h-4 w-2/3 bg-slate-700 rounded"></div>
                  <div className="h-3 w-1/2 bg-slate-700/70 rounded"></div>
                </div>
              ))}
            </div>
          </div>
        ) : documentsError ? (
          <div
            role="alert"
            className="rounded-lg bg-rose-950/20 border border-rose-800/40 p-6 text-center space-y-2"
          >
            <p className="text-sm font-medium text-rose-200">
              {documentsError}
            </p>
            <button
              type="button"
              onClick={handleRefreshDocuments}
              aria-label="Retry loading indexed documents"
              className="mt-2 text-xs font-semibold text-rose-200 hover:text-white px-3.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
            >
              Retry
            </button>
          </div>
        ) : documents.length === 0 ? (
          <div className="rounded-lg bg-slate-800/50 border border-dashed border-slate-700 p-6 text-center space-y-1.5">
            <h3 className="text-sm sm:text-base font-semibold text-slate-300">
              No indexed documents yet
            </h3>
            <p className="text-xs sm:text-sm text-slate-400 max-w-md mx-auto">
              Ingest a supported server-side document above to index chunks into the RAG vector store.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {documents.map((doc, index) => {
              const filename =
                typeof doc?.filename === "string" && doc.filename.trim()
                  ? doc.filename.trim()
                  : null;
              const docType =
                typeof doc?.doc_type === "string" && doc.doc_type.trim()
                  ? doc.doc_type.trim().replace(/^\./, "")
                  : null;
              const hasChunkCount =
                typeof doc?.chunk_count === "number" &&
                Number.isFinite(doc.chunk_count);
              const createdAt = doc?.created_at || null;

              return (
                <div
                  key={doc?.document_id ?? filename ?? index}
                  className="rounded-xl bg-slate-800/80 border border-slate-700/60 p-4 flex flex-col justify-between gap-3 hover:border-slate-600 transition-colors"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1.5">
                      <p className="text-sm sm:text-base font-semibold text-slate-100 break-all">
                        {filename || "Untitled document"}
                      </p>

                      {(docType || hasChunkCount) && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {docType && (
                            <span className="text-[11px] px-2 py-0.5 rounded-full font-medium uppercase bg-teal-500/15 text-teal-300 border border-teal-500/30">
                              {docType}
                            </span>
                          )}
                          {hasChunkCount && (
                            <span className="text-[11px] px-2 py-0.5 rounded-full font-medium bg-slate-700/60 text-slate-200 border border-slate-600/60">
                              {doc.chunk_count}{" "}
                              {doc.chunk_count === 1 ? "chunk" : "chunks"}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {filename && (
                      <button
                        type="button"
                        onClick={() => handleRequestDeleteDocument(doc)}
                        disabled={deletingFilename !== null}
                        aria-label={`Delete document ${filename}`}
                        title={`Delete ${filename}`}
                        className="text-xs px-2.5 py-1 rounded-md text-slate-400 hover:text-rose-300 hover:bg-rose-500/15 border border-slate-700/60 hover:border-rose-500/30 transition-colors disabled:opacity-50 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                      >
                        {deletingFilename === filename ? "Deleting..." : "Delete"}
                      </button>
                    )}
                  </div>

                  {createdAt && (
                    <div className="pt-2 border-t border-slate-700/40 text-[11px] text-slate-400">
                      Indexed:{" "}
                      <span className="text-slate-300">
                        {formatDate(createdAt)}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Delete Document Confirmation Modal */}
      {documentToDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-document-dialog-title"
          aria-describedby="delete-document-dialog-description"
        >
          <div
            className="fixed inset-0"
            onClick={handleCancelDeleteDocument}
            aria-hidden="true"
          />

          <div
            ref={deleteDialogRef}
            className="relative w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto bg-slate-900 border border-slate-700/80 rounded-xl p-5 sm:p-6 shadow-2xl z-10 modal-fade-in"
          >
            <h2
              id="delete-document-dialog-title"
              className="text-base sm:text-lg font-semibold text-white"
            >
              Delete Indexed Document?
            </h2>
            <p
              id="delete-document-dialog-description"
              className="text-xs sm:text-sm text-slate-400 mt-1.5 leading-relaxed"
            >
              This permanently removes{" "}
              <span className="font-mono text-slate-200 break-all">
                {documentToDelete.filename}
              </span>{" "}
              and its indexed chunks from the RAG vector store.
            </p>

            <div className="flex flex-wrap items-center justify-end gap-2.5 sm:gap-3 mt-5 pt-4 border-t border-slate-800">
              <button
                ref={cancelDocumentDeleteRef}
                type="button"
                onClick={handleCancelDeleteDocument}
                disabled={deletingFilename !== null}
                className="px-4 py-2 rounded-lg text-sm font-medium text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700/80 border border-slate-700 disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteDocument}
                disabled={deletingFilename !== null}
                className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-rose-600 hover:bg-rose-500 disabled:opacity-50 transition-colors shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
              >
                {deletingFilename === documentToDelete.filename
                  ? "Deleting..."
                  : "Delete Document"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Memory;