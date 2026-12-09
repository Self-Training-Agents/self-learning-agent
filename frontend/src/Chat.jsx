import { useState, useEffect, useRef, useCallback, createContext, useContext } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { API_ENDPOINTS, apiFetch, buildApiHeaders, parseApiError } from "./api";
import { incrementCompletedInteractions } from "./interactions";

const ToastContext = createContext(null);

function formatTimestamp(dateValue) {
  if (!dateValue) return "";
  try {
    const date = dateValue instanceof Date ? dateValue : new Date(dateValue);
    if (isNaN(date.getTime())) return "";
    return date.toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return "";
  }
}

function CodeBlock({ children, className }) {
  const showToast = useContext(ToastContext);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const timeoutRef = useRef(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  const match = /language-(\w+)/.exec(className || "");
  const language = match ? match[1] : "";
  const rawCode = (
    Array.isArray(children)
      ? children.map((c) => (typeof c === "string" ? c : String(c ?? ""))).join("")
      : typeof children === "string"
      ? children
      : String(children ?? "")
  ).replace(/\n$/, "");

  const handleCopy = async () => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
    }
    setCopyError(false);

    let success = false;
    if (navigator?.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(rawCode);
        success = true;
      } catch {
        success = false;
      }
    }

    if (!success && typeof document !== "undefined") {
      try {
        const textArea = document.createElement("textarea");
        textArea.value = rawCode;
        textArea.style.position = "fixed";
        textArea.style.left = "-999999px";
        textArea.style.top = "-999999px";
        textArea.setAttribute("readonly", "");
        document.body.appendChild(textArea);
        textArea.select();
        success = document.execCommand("copy");
        document.body.removeChild(textArea);
      } catch {
        success = false;
      }
    }

    if (success) {
      setCopied(true);
      setCopyError(false);
      showToast?.("Code copied to clipboard", "success");
      timeoutRef.current = setTimeout(() => {
        setCopied(false);
      }, 2000);
    } else {
      setCopyError(true);
      setCopied(false);
      showToast?.("Failed to copy code", "error");
      timeoutRef.current = setTimeout(() => {
        setCopyError(false);
      }, 3000);
    }
  };

  return (
    <div className="my-3 w-full max-w-full min-w-0 rounded-lg overflow-hidden border border-slate-700/80 bg-slate-950 text-slate-200">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-slate-900 border-b border-slate-800 text-xs text-slate-400">
        <span className="font-mono text-xs uppercase tracking-wider text-slate-400 truncate">
          {language || "code"}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          title={copied ? "Copied code!" : copyError ? "Failed to copy" : "Copy code"}
          aria-label={copied ? "Copied code" : copyError ? "Failed to copy code" : "Copy code to clipboard"}
          className={`shrink-0 flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium transition-colors border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900 ${
            copied
              ? "bg-teal-500/20 text-teal-300 border-teal-500/40"
              : copyError
              ? "bg-rose-500/20 text-rose-300 border-rose-500/40"
              : "text-slate-400 hover:text-slate-200 hover:bg-slate-800 border-slate-800"
          }`}
        >
          {copied ? (
            <>
              <svg className="w-3.5 h-3.5 text-teal-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" />
              </svg>
              <span>Copied!</span>
            </>
          ) : copyError ? (
            <>
              <svg className="w-3.5 h-3.5 text-rose-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
              </svg>
              <span>Failed to copy</span>
            </>
          ) : (
            <>
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
              </svg>
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <div className="p-3 overflow-x-auto max-w-full text-xs sm:text-sm font-mono leading-relaxed whitespace-pre">
        <code className="block text-slate-200">{rawCode}</code>
      </div>
    </div>
  );
}

const markdownComponents = {
  h1({ children }) {
    return <h1 className="text-xl sm:text-2xl font-bold mt-4 mb-2 text-white">{children}</h1>;
  },
  h2({ children }) {
    return <h2 className="text-lg sm:text-xl font-bold mt-3 mb-2 text-white">{children}</h2>;
  },
  h3({ children }) {
    return <h3 className="text-base sm:text-lg font-semibold mt-2.5 mb-1.5 text-slate-100">{children}</h3>;
  },
  h4({ children }) {
    return <h4 className="text-sm sm:text-base font-semibold mt-2 mb-1 text-slate-200">{children}</h4>;
  },
  p({ children }) {
    return <p className="mb-2.5 last:mb-0 leading-relaxed text-slate-200">{children}</p>;
  },
  ul({ children }) {
    return <ul className="list-disc list-outside ml-4 sm:ml-5 mb-2.5 space-y-1 text-slate-200">{children}</ul>;
  },
  ol({ children }) {
    return <ol className="list-decimal list-outside ml-4 sm:ml-5 mb-2.5 space-y-1 text-slate-200">{children}</ol>;
  },
  li({ children }) {
    return <li className="leading-relaxed pl-1">{children}</li>;
  },
  blockquote({ children }) {
    return (
      <blockquote className="border-l-4 border-teal-500/60 bg-slate-800/40 pl-3 pr-2 py-1.5 my-2.5 text-slate-300 italic rounded-r">
        {children}
      </blockquote>
    );
  },
  a({ href, children }) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-teal-400 hover:text-teal-300 underline underline-offset-2 break-words [overflow-wrap:anywhere] transition-colors"
      >
        {children}
      </a>
    );
  },
  table({ children }) {
    return (
      <div className="overflow-x-auto my-3 border border-slate-700/80 rounded-lg w-full max-w-full">
        <table className="min-w-full divide-y divide-slate-700 text-left text-xs sm:text-sm">
          {children}
        </table>
      </div>
    );
  },
  thead({ children }) {
    return <thead className="bg-slate-800 text-slate-200 font-semibold">{children}</thead>;
  },
  tbody({ children }) {
    return <tbody className="divide-y divide-slate-800/80 bg-slate-900/60">{children}</tbody>;
  },
  tr({ children }) {
    return <tr className="hover:bg-slate-800/50 transition-colors">{children}</tr>;
  },
  th({ children }) {
    return <th className="px-3 py-2 text-left font-semibold text-slate-200 whitespace-nowrap">{children}</th>;
  },
  td({ children }) {
    return <td className="px-3 py-2 text-slate-300 align-top">{children}</td>;
  },
  code({ children, ...props }) {
    return (
      <code
        className="px-1.5 py-0.5 rounded text-teal-300 bg-slate-950 font-mono text-xs border border-slate-800 break-words [overflow-wrap:anywhere]"
        {...props}
      >
        {children}
      </code>
    );
  },
  pre({ children }) {
    const rawContent = children?.props?.children;
    const className = children?.props?.className;
    return (
      <CodeBlock className={className}>
        {rawContent}
      </CodeBlock>
    );
  },
  hr() {
    return <hr className="my-4 border-slate-700/60" />;
  },
};

function generateSessionId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `session_${crypto.randomUUID()}`;
  }
  return `session_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
}

function getSessionStorageKey(userId) {
  return `agent_active_session_id_${userId || "demo_user"}`;
}

function getChatPrefsStorageKey(userId) {
  return `agent_chat_prefs_${userId || "demo_user"}`;
}

function getInitialChatPrefs(userId) {
  const storageKey = getChatPrefsStorageKey(userId);
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) {
      return { useRag: true, useMemory: true };
    }
    const parsed = JSON.parse(raw);
    return {
      useRag: typeof parsed?.useRag === "boolean" ? parsed.useRag : true,
      useMemory: typeof parsed?.useMemory === "boolean" ? parsed.useMemory : true,
    };
  } catch {
    return { useRag: true, useMemory: true };
  }
}

function saveChatPrefs(userId, prefs) {
  const storageKey = getChatPrefsStorageKey(userId);
  try {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        useRag: Boolean(prefs?.useRag),
        useMemory: Boolean(prefs?.useMemory),
      })
    );
  } catch {
    // Ignore storage failures
  }
}

function formatLatencyMs(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  return `${(ms / 1000).toFixed(2)} s`;
}

function formatSessionLabel(sessionId) {
  if (!sessionId || typeof sessionId !== "string") return "Untitled Session";
  if (sessionId.length <= 20) return sessionId;
  return `${sessionId.slice(0, 12)}…${sessionId.slice(-6)}`;
}

function formatSessionTimestamp(dateValue) {
  if (!dateValue) return "";
  try {
    const date = dateValue instanceof Date ? dateValue : new Date(dateValue);
    if (isNaN(date.getTime())) return "";
    return date.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function persistActiveSessionId(userId, nextSessionId) {
  try {
    localStorage.setItem(getSessionStorageKey(userId), nextSessionId);
  } catch {
    // Ignore storage failures
  }
}

function getInitialSessionId(userId) {
  const storageKey = getSessionStorageKey(userId);
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved && saved.trim()) return saved.trim();
    const fresh = generateSessionId();
    localStorage.setItem(storageKey, fresh);
    return fresh;
  } catch {
    return generateSessionId();
  }
}

/**
 * Safely normalizes /chat response metadata fields without assuming shapes.
 */
function normalizeAssistantMeta(data) {
  const memoriesUsed = Array.isArray(data?.memories_used)
    ? data.memories_used.filter((m) => typeof m === "string" && m.trim().length > 0)
    : [];

  const ragChunksUsed = Array.isArray(data?.rag_chunks_used)
    ? data.rag_chunks_used.filter((c) => typeof c === "string" && c.trim().length > 0)
    : [];

  const appliedGuidance = Array.isArray(data?.applied_guidance)
    ? data.applied_guidance.filter((g) => typeof g === "string" && g.trim().length > 0)
    : [];

  const rawExtracted =
    data?.memory_extracted && typeof data.memory_extracted === "object"
      ? data.memory_extracted
      : null;

  const memoryExtracted =
    rawExtracted && rawExtracted.should_remember === true
      ? {
          content:
            typeof rawExtracted.content === "string"
              ? rawExtracted.content.trim()
              : "",
          type:
            typeof rawExtracted.type === "string"
              ? rawExtracted.type.trim()
              : "",
          scope:
            typeof rawExtracted.scope === "string"
              ? rawExtracted.scope.trim()
              : "",
        }
      : null;

  return { memoriesUsed, ragChunksUsed, appliedGuidance, memoryExtracted };
}

function hasRetrievalMetadataFields(msg) {
  if (!msg || typeof msg !== "object") return false;
  return (
    Array.isArray(msg.memories_used) ||
    Array.isArray(msg.rag_chunks_used) ||
    Array.isArray(msg.applied_guidance) ||
    (msg.memory_extracted !== undefined && msg.memory_extracted !== null)
  );
}

/**
 * Compact, secondary status strip showing retrieved memories, applied guidelines, RAG chunks, and learned memory.
 */
function RetrievalMetadata({
  memoriesUsed = [],
  ragChunksUsed = [],
  appliedGuidance = [],
  memoryExtracted = null,
  metadataUnavailable = false,
  isExpanded = false,
  onToggle,
  panelId,
}) {
  const safeMemories = Array.isArray(memoriesUsed) ? memoriesUsed : [];
  const safeRagChunks = Array.isArray(ragChunksUsed) ? ragChunksUsed : [];
  const safeGuidance = Array.isArray(appliedGuidance) ? appliedGuidance : [];
  const hasLearnedMemory = Boolean(memoryExtracted);

  if (
    safeMemories.length === 0 &&
    safeRagChunks.length === 0 &&
    safeGuidance.length === 0 &&
    !hasLearnedMemory
  ) {
    if (metadataUnavailable) {
      return (
        <div className="mt-3 pt-2.5 border-t border-slate-700/40 text-[11px] sm:text-xs text-slate-500">
          Restored from session history — retrieval metadata is not saved across reloads.
        </div>
      );
    }
    return null;
  }

  return (
    <div className="mt-3 pt-2.5 border-t border-slate-700/40 text-[11px] sm:text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {hasLearnedMemory && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
              <svg
                className="w-3 h-3 shrink-0"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M5 13l4 4L19 7"
                />
              </svg>
              <span>Memory learned</span>
            </span>
          )}

          {safeMemories.length > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium bg-teal-500/10 text-teal-300 border border-teal-500/25">
              <span>
                {safeMemories.length}{" "}
                {safeMemories.length === 1 ? "memory" : "memories"} retrieved
              </span>
            </span>
          )}

          {safeGuidance.length > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium bg-purple-500/10 text-purple-300 border border-purple-500/25">
              <span>
                {safeGuidance.length} learned{" "}
                {safeGuidance.length === 1 ? "guideline" : "guidelines"}
              </span>
            </span>
          )}

          {safeRagChunks.length > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium bg-indigo-500/10 text-indigo-300 border border-indigo-500/25">
              <span>
                {safeRagChunks.length} RAG{" "}
                {safeRagChunks.length === 1 ? "chunk" : "chunks"} retrieved
              </span>
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onToggle}
          aria-expanded={isExpanded}
          aria-controls={panelId}
          className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-200 px-2 py-0.5 rounded hover:bg-slate-700/50 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-800"
        >
          <span>{isExpanded ? "Hide details" : "Details"}</span>
          <svg
            className={`w-3.5 h-3.5 transition-transform ${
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
        </button>
      </div>

      {isExpanded && (
        <div
          id={panelId}
          className="mt-2.5 rounded-lg bg-slate-900/60 border border-slate-700/60 p-2.5 sm:p-3 space-y-2.5 text-slate-300"
        >
          {hasLearnedMemory && (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-emerald-300 uppercase tracking-wide">
                <span>Learned Memory</span>
                {memoryExtracted.type && (
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 normal-case font-normal">
                    {memoryExtracted.type.replace(/_/g, " ")}
                  </span>
                )}
                {memoryExtracted.scope && (
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700 normal-case font-normal">
                    {memoryExtracted.scope}
                  </span>
                )}
              </div>
              {memoryExtracted.content && (
                <p className="text-xs text-slate-200 leading-relaxed break-words [overflow-wrap:anywhere]">
                  {memoryExtracted.content}
                </p>
              )}
            </div>
          )}

          {safeGuidance.length > 0 && (
            <div className="space-y-1">
              <p className="text-[11px] font-semibold text-purple-300 uppercase tracking-wide">
                Applied Behavioral Guidelines ({safeGuidance.length})
              </p>
              <ul className="space-y-1 list-disc list-inside text-xs text-slate-300">
                {safeGuidance.map((guideline, i) => (
                  <li
                    key={`${guideline}-${i}`}
                    className="leading-relaxed break-words [overflow-wrap:anywhere]"
                  >
                    {guideline}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {safeMemories.length > 0 && (
            <div className="space-y-1">
              <p className="text-[11px] font-semibold text-teal-300 uppercase tracking-wide">
                Retrieved Memories ({safeMemories.length})
              </p>
              <ul className="space-y-1 list-disc list-inside text-xs text-slate-300">
                {safeMemories.map((memText, i) => (
                  <li
                    key={`${memText}-${i}`}
                    className="leading-relaxed break-words [overflow-wrap:anywhere]"
                  >
                    {memText}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {safeRagChunks.length > 0 && (
            <div className="space-y-1">
              <p className="text-[11px] font-semibold text-indigo-300 uppercase tracking-wide">
                RAG Document Context ({safeRagChunks.length})
              </p>
              <ul className="space-y-1 list-disc list-inside text-xs text-slate-300">
                {safeRagChunks.map((chunkText, i) => (
                  <li
                    key={`${chunkText}-${i}`}
                    className="leading-relaxed break-words [overflow-wrap:anywhere]"
                  >
                    {chunkText}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Chat({
  userId = "demo_user",
  isActive = true,
  onInteractionCompleted,
}) {
  const [prevUserId, setPrevUserId] = useState(userId);
  const [sessionId, setSessionId] = useState(() => getInitialSessionId(userId));
  const [useRag, setUseRag] = useState(() => getInitialChatPrefs(userId).useRag);
  const [useMemory, setUseMemory] = useState(
    () => getInitialChatPrefs(userId).useMemory
  );
  const [message, setMessage] = useState("");
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const [copiedIndex, setCopiedIndex] = useState(null);
  const [copyErrorIndex, setCopyErrorIndex] = useState(null);
  const [showClearModal, setShowClearModal] = useState(false);
  const [toast, setToast] = useState(null);
  const [expandedMetaIndices, setExpandedMetaIndices] = useState({});

  // Session browser & session management state
  const [showSessionsPanel, setShowSessionsPanel] = useState(false);
  const [sessions, setSessions] = useState([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState(null);
  const [sessionsTrigger, setSessionsTrigger] = useState(0);
  const [sessionMessagesLoading, setSessionMessagesLoading] = useState(false);
  const [sessionToDelete, setSessionToDelete] = useState(null);
  const [deletingSession, setDeletingSession] = useState(false);
  const [sessionDeleteError, setSessionDeleteError] = useState(null);
  const [pendingDraftAction, setPendingDraftAction] = useState(null);

  const messagesEndRef = useRef(null);
  const copyTimeoutRef = useRef(null);
  const toastTimeoutRef = useRef(null);
  const toastIdRef = useRef(0);
  const clearButtonRef = useRef(null);
  const dialogRef = useRef(null);
  const cancelButtonRef = useRef(null);
  const previouslyFocusedElementRef = useRef(null);
  const inputRef = useRef(null);
  const abortControllerRef = useRef(null);
  const isMountedRef = useRef(true);
  const activeSessionKeyRef = useRef(`${userId}:${sessionId}`);
  const activeUserIdRef = useRef(userId);

  if (userId !== prevUserId) {
    const nextPrefs = getInitialChatPrefs(userId);
    setPrevUserId(userId);
    setSessionId(getInitialSessionId(userId));
    setUseRag(nextPrefs.useRag);
    setUseMemory(nextPrefs.useMemory);
    setMessage("");
    setMessages([]);
    setLoading(false);
    setError(null);
    setCopiedIndex(null);
    setCopyErrorIndex(null);
    setShowClearModal(false);
    setExpandedMetaIndices({});
    setSessions([]);
    setSessionsLoading(true);
    setSessionsError(null);
    setSessionMessagesLoading(false);
    setSessionToDelete(null);
    setDeletingSession(false);
    setSessionDeleteError(null);
    setPendingDraftAction(null);
  }

  useEffect(() => {
    activeSessionKeyRef.current = `${userId}:${sessionId}`;
    activeUserIdRef.current = userId;
  }, [userId, sessionId]);

  const scrollToBottom = (behavior = "smooth") => {
    messagesEndRef.current?.scrollIntoView({ behavior });
  };

  useEffect(() => {
    if (isActive) {
      scrollToBottom("smooth");
    }
  }, [messages, loading, isActive]);

  useEffect(() => {
    let ignore = false;
    const requestUserId = userId;
    async function loadUserSessions() {
      setSessionsLoading(true);
      setSessionsError(null);
      try {
        const res = await apiFetch(API_ENDPOINTS.sessions(requestUserId), {
          headers: buildApiHeaders(),
        });
        if (ignore || !isMountedRef.current) return;
        if (!res.ok) {
          const detail = await parseApiError(
            res,
            `Failed to load conversation sessions (${res.status})`
          );
          if (!ignore && isMountedRef.current) {
            setSessionsError(detail);
            setSessions([]);
          }
          return;
        }
        const data = await res.json();
        if (!ignore && isMountedRef.current) {
          setSessions(Array.isArray(data?.sessions) ? data.sessions : []);
          setSessionsError(null);
        }
      } catch (err) {
        if (!ignore && isMountedRef.current) {
          setSessionsError(
            err?.message && !err.message.toLowerCase().includes("failed to fetch")
              ? err.message
              : "Unable to load conversation history right now."
          );
          setSessions([]);
        }
      } finally {
        if (!ignore && isMountedRef.current) {
          setSessionsLoading(false);
        }
      }
    }
    if (userId) {
      loadUserSessions();
    }
    return () => {
      ignore = true;
    };
  }, [userId, sessionsTrigger]);

  useEffect(() => {
    let ignore = false;
    async function loadPersistedSession() {
      setSessionMessagesLoading(true);
      try {
        const res = await apiFetch(API_ENDPOINTS.session(userId, sessionId), {
          headers: buildApiHeaders(),
        });
        if (!res.ok) {
          if (!ignore && res.status !== 404) {
            const detail = await parseApiError(
              res,
              `Failed to restore chat session (${res.status})`
            );
            setError(detail);
          }
          return;
        }
        const data = await res.json();
        if (!ignore && Array.isArray(data.messages) && data.messages.length > 0) {
          setMessages((prev) =>
            prev.length === 0
              ? data.messages.map((m) => {
                  const isAssistant = m.role === "assistant";
                  const hasMeta = isAssistant && hasRetrievalMetadataFields(m);
                  const normalizedMeta = hasMeta
                    ? normalizeAssistantMeta(m)
                    : {
                        memoriesUsed: [],
                        ragChunksUsed: [],
                        appliedGuidance: [],
                        memoryExtracted: null,
                      };
                  return {
                    role: m.role,
                    content: m.content,
                    createdAt: m.timestamp || m.created_at || undefined,
                    feedbackSubmitted: false,
                    ...normalizedMeta,
                    metadataUnavailable: isAssistant ? !hasMeta : false,
                  };
                })
              : prev
          );
        }
      } catch {
        // Backend offline; keep clean empty state
      } finally {
        if (!ignore && isMountedRef.current) {
          setSessionMessagesLoading(false);
        }
      }
    }
    if (userId && sessionId) {
      loadPersistedSession();
    }
    return () => {
      ignore = true;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, [userId, sessionId]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
      if (toastTimeoutRef.current) {
        clearTimeout(toastTimeoutRef.current);
      }
    };
  }, []);

  const showToast = useCallback((message, type = "info") => {
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current);
    }
    toastIdRef.current += 1;
    setToast({ message, type, id: toastIdRef.current });
    toastTimeoutRef.current = setTimeout(() => {
      setToast(null);
    }, 3000);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current);
    }
    setToast(null);
  }, []);

  const activeModalOpen =
    showClearModal || Boolean(sessionToDelete) || Boolean(pendingDraftAction);

  // Modal focus management: focus into dialog on open, restore focus on close
  useEffect(() => {
    if (activeModalOpen) {
      previouslyFocusedElementRef.current = document.activeElement;
      const timer = setTimeout(() => {
        cancelButtonRef.current?.focus();
      }, 0);
      return () => clearTimeout(timer);
    } else if (previouslyFocusedElementRef.current) {
      const prevEl = previouslyFocusedElementRef.current;
      previouslyFocusedElementRef.current = null;
      setTimeout(() => {
        if (prevEl && typeof prevEl.focus === "function" && !prevEl.disabled) {
          prevEl.focus();
        } else {
          inputRef.current?.focus();
        }
      }, 0);
    }
  }, [activeModalOpen]);

  // Modal keyboard navigation: Escape to close, Tab focus trapping
  useEffect(() => {
    if (!activeModalOpen) return;

    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        if (sessionToDelete && !deletingSession) {
          setSessionToDelete(null);
          setSessionDeleteError(null);
        } else if (pendingDraftAction) {
          setPendingDraftAction(null);
        } else if (showClearModal) {
          setShowClearModal(false);
        }
        return;
      }

      if (e.key === "Tab") {
        if (!dialogRef.current) return;
        const focusableElements = Array.from(
          dialogRef.current.querySelectorAll(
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
        } else {
          if (document.activeElement === lastElement) {
            e.preventDefault();
            firstElement.focus();
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [activeModalOpen, showClearModal, sessionToDelete, deletingSession, pendingDraftAction]);

  const performSessionSwitch = useCallback(
    (targetSessionId, { clearDraft = true } = {}) => {
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      activeSessionKeyRef.current = `${userId}:${targetSessionId}`;
      persistActiveSessionId(userId, targetSessionId);
      setLoading(false);
      if (clearDraft) {
        setMessage("");
      }
      setMessages([]);
      setCopiedIndex(null);
      setCopyErrorIndex(null);
      setExpandedMetaIndices({});
      setError(null);
      setSessionId(targetSessionId);
    },
    [userId]
  );

  const handleSelectSession = (targetSessionId) => {
    if (!targetSessionId || targetSessionId === sessionId) return;
    if (message.trim().length > 0) {
      setPendingDraftAction({ type: "switch", sessionId: targetSessionId });
      return;
    }
    performSessionSwitch(targetSessionId, { clearDraft: true });
  };

  const handleRequestNewChat = () => {
    if (message.trim().length > 0) {
      setPendingDraftAction({ type: "new_chat" });
      return;
    }
    const nextSession = generateSessionId();
    performSessionSwitch(nextSession, { clearDraft: true });
    showToast("Started a new chat session", "info");
  };

  const handleCancelDraftAction = () => {
    setPendingDraftAction(null);
  };

  const handleConfirmDraftAction = () => {
    if (!pendingDraftAction) return;
    const action = pendingDraftAction;
    setPendingDraftAction(null);
    if (action.type === "new_chat") {
      performSessionSwitch(generateSessionId(), { clearDraft: true });
      showToast("Started a new chat session", "info");
    } else if (action.type === "switch" && action.sessionId) {
      performSessionSwitch(action.sessionId, { clearDraft: true });
    }
  };

  const handleCancelDeleteSession = () => {
    if (deletingSession) return;
    setSessionToDelete(null);
    setSessionDeleteError(null);
  };

  const handleConfirmDeleteSession = async () => {
    if (!sessionToDelete || deletingSession) return;
    const targetId = sessionToDelete.session_id;
    const requestUserId = userId;
    setDeletingSession(true);
    setSessionDeleteError(null);

    try {
      const res = await apiFetch(API_ENDPOINTS.session(requestUserId, targetId), {
        method: "DELETE",
        headers: buildApiHeaders(),
      });
      if (!isMountedRef.current || activeUserIdRef.current !== requestUserId) {
        return;
      }
      if (!res.ok) {
        throw new Error(
          await parseApiError(res, `Failed to delete session (${res.status})`)
        );
      }
      const data = await res.json();
      if (!isMountedRef.current || activeUserIdRef.current !== requestUserId) {
        return;
      }
      if (data?.success === false) {
        throw new Error(
          "Session could not be deleted (it may already be removed or not yet persisted)."
        );
      }

      const remainingSessions = sessions.filter((s) => s.session_id !== targetId);
      setSessions(remainingSessions);
      setSessionToDelete(null);
      setSessionDeleteError(null);

      if (targetId === sessionId) {
        if (remainingSessions.length > 0) {
          performSessionSwitch(remainingSessions[0].session_id, {
            clearDraft: true,
          });
        } else {
          performSessionSwitch(generateSessionId(), { clearDraft: true });
        }
      }
      showToast("Conversation session deleted.", "success");
    } catch (err) {
      if (isMountedRef.current && activeUserIdRef.current === requestUserId) {
        setSessionDeleteError(
          err?.message || "Failed to delete conversation session."
        );
      }
    } finally {
      if (isMountedRef.current) {
        setDeletingSession(false);
      }
    }
  };

  const handleCancelClear = () => {
    setShowClearModal(false);
  };

  const handleConfirmClear = () => {
    if (copyTimeoutRef.current) {
      clearTimeout(copyTimeoutRef.current);
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    const nextSession = generateSessionId();
    try {
      localStorage.setItem(getSessionStorageKey(userId), nextSession);
    } catch {
      // Ignore storage failures
    }
    setMessages([]);
    setSessionId(nextSession);
    setCopiedIndex(null);
    setCopyErrorIndex(null);
    setExpandedMetaIndices({});
    setError(null);
    setLoading(false);
    setShowClearModal(false);
    showToast("Started a new conversation session", "info");
  };

  const handleToggleRag = () => {
    const next = !useRag;
    setUseRag(next);
    saveChatPrefs(userId, { useRag: next, useMemory });
  };

  const handleToggleMemory = () => {
    const next = !useMemory;
    setUseMemory(next);
    saveChatPrefs(userId, { useRag, useMemory: next });
  };

  const handleStopGenerating = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setLoading(false);
    setError(null);
    showToast("Response generation stopped.", "info");
    inputRef.current?.focus();
  };

  const handleCopy = async (index, textToCopy) => {
    if (copyTimeoutRef.current) {
      clearTimeout(copyTimeoutRef.current);
    }
    setCopyErrorIndex(null);

    let success = false;

    if (navigator?.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(textToCopy);
        success = true;
      } catch {
        success = false;
      }
    }

    if (!success && typeof document !== "undefined") {
      try {
        const textArea = document.createElement("textarea");
        textArea.value = textToCopy;
        textArea.style.position = "fixed";
        textArea.style.left = "-999999px";
        textArea.style.top = "-999999px";
        textArea.setAttribute("readonly", "");
        document.body.appendChild(textArea);
        textArea.select();
        success = document.execCommand("copy");
        document.body.removeChild(textArea);
      } catch {
        success = false;
      }
    }

    if (success) {
      setCopiedIndex(index);
      setCopyErrorIndex(null);
      showToast("Response copied to clipboard", "success");
      copyTimeoutRef.current = setTimeout(() => {
        setCopiedIndex(null);
      }, 2000);
    } else {
      setCopyErrorIndex(index);
      setCopiedIndex(null);
      showToast("Failed to copy response", "error");
      copyTimeoutRef.current = setTimeout(() => {
        setCopyErrorIndex(null);
      }, 3000);
    }
  };

  const sendMessage = async () => {
    if (!message.trim() || loading) return;

    const userMessage = message.trim();
    const requestUserId = userId;
    const requestSessionKey = `${requestUserId}:${sessionId}`;
    const requestUseRag = useRag;
    const requestUseMemory = useMemory;
    const requestStartedAt =
      typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now()
        : Date.now();
    setError(null);

    const userTimestamp = new Date().toISOString();

    setMessages((prev) => [
      ...prev,
      {
        role: "user",
        content: userMessage,
        createdAt: userTimestamp,
      },
    ]);

    setMessage("");
    setLoading(true);

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const response = await apiFetch(API_ENDPOINTS.chat(), {
        method: "POST",
        headers: buildApiHeaders({
          "Content-Type": "application/json",
        }),
        signal: controller.signal,
        body: JSON.stringify({
          user_id: requestUserId,
          session_id: sessionId,
          message: userMessage,
          use_rag: requestUseRag,
          use_memory: requestUseMemory,
        }),
      });

      if (
        !isMountedRef.current ||
        controller.signal.aborted ||
        activeSessionKeyRef.current !== requestSessionKey
      ) {
        return;
      }

      if (!response.ok) {
        throw new Error(
          await parseApiError(
            response,
            `Backend returned status ${response.status} (${response.statusText})`
          )
        );
      }

      const data = await response.json();

      if (
        !isMountedRef.current ||
        controller.signal.aborted ||
        activeSessionKeyRef.current !== requestSessionKey
      ) {
        return;
      }

      const elapsedNow =
        typeof performance !== "undefined" && typeof performance.now === "function"
          ? performance.now()
          : Date.now();
      const clientLatencyMs = Math.max(0, Math.round(elapsedNow - requestStartedAt));

      // Safely persist completed interaction count for the active user
      if (onInteractionCompleted) {
        onInteractionCompleted(requestUserId);
      } else {
        incrementCompletedInteractions(requestUserId);
      }

      const assistantTimestamp = new Date().toISOString();
      const assistantMeta = normalizeAssistantMeta(data);

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: data.response,
          interactionId: data.interaction_id || null,
          userQuery: userMessage,
          feedback: null,
          pendingFeedback: null,
          feedbackComment: "",
          feedbackSubmitted: false,
          feedbackLoading: false,
          feedbackError: null,
          createdAt: assistantTimestamp,
          clientLatencyMs,
          backendLatencyMs:
            typeof data?.latency_ms === "number" ? data.latency_ms : null,
          memoriesUsed: assistantMeta.memoriesUsed,
          ragChunksUsed: assistantMeta.ragChunksUsed,
          appliedGuidance: assistantMeta.appliedGuidance,
          memoryExtracted: assistantMeta.memoryExtracted,
          metadataUnavailable: false,
        },
      ]);
      setSessionsTrigger((n) => n + 1);
    } catch (err) {
      if (
        err?.name === "AbortError" ||
        controller.signal.aborted ||
        !isMountedRef.current ||
        activeSessionKeyRef.current !== requestSessionKey
      ) {
        return;
      }
      console.error("Chat error:", err);
      let errorMessage = err.message || "Unable to connect to the agent backend.";
      if (err.message && err.message.toLowerCase().includes("failed to fetch")) {
        errorMessage =
          "Cannot connect to the AI backend. Please make sure the backend server is running.";
      }
      setError(errorMessage);
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (
        isMountedRef.current &&
        activeSessionKeyRef.current === requestSessionKey &&
        !controller.signal.aborted
      ) {
        setLoading(false);
      }
    }
  };

  const handleFeedback = (index, type) => {
    const rating = type === "up" ? "positive" : "negative";
    setMessages((prev) =>
      prev.map((msg, i) => {
        if (i !== index || msg.feedbackSubmitted || msg.feedbackLoading) return msg;
        const nextPending = msg.pendingFeedback === rating ? null : rating;
        return {
          ...msg,
          pendingFeedback: nextPending,
          feedbackError: null,
        };
      })
    );
  };

  const handleFeedbackCommentChange = (index, comment) => {
    setMessages((prev) =>
      prev.map((msg, i) => (i === index ? { ...msg, feedbackComment: comment } : msg))
    );
  };

  const handleCancelFeedback = (index) => {
    setMessages((prev) =>
      prev.map((msg, i) =>
        i === index ? { ...msg, pendingFeedback: null, feedbackError: null } : msg
      )
    );
  };

  const handleSubmitFeedback = async (index) => {
    const targetMsg = messages[index];
    if (
      !targetMsg ||
      !targetMsg.pendingFeedback ||
      targetMsg.feedbackSubmitted ||
      targetMsg.feedbackLoading
    ) {
      return;
    }

    const rating = targetMsg.pendingFeedback;
    const comment = (targetMsg.feedbackComment || "").trim();
    const requestSessionKey = `${userId}:${sessionId}`;

    setMessages((prev) =>
      prev.map((msg, i) =>
        i === index ? { ...msg, feedbackLoading: true, feedbackError: null } : msg
      )
    );

    try {
      const res = await apiFetch(API_ENDPOINTS.feedback(), {
        method: "POST",
        headers: buildApiHeaders({
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({
          interaction_id: targetMsg.interactionId || undefined,
          query: targetMsg.userQuery || "Chat query",
          response: targetMsg.content,
          rating,
          comment: comment || undefined,
          user_id: userId,
          session_id: sessionId,
        }),
      });

      if (
        !isMountedRef.current ||
        activeSessionKeyRef.current !== requestSessionKey
      ) {
        return;
      }

      if (!res.ok) {
        if (res.status === 409) {
          setMessages((prev) =>
            prev.map((msg, i) =>
              i === index
                ? {
                    ...msg,
                    feedbackLoading: false,
                    feedbackSubmitted: true,
                    pendingFeedback: null,
                    feedback: rating === "positive" ? "up" : "down",
                  }
                : msg
            )
          );
          showToast("Feedback already recorded for this response", "info");
          return;
        }
        throw new Error(
          await parseApiError(res, `Backend returned status ${res.status}`)
        );
      }

      setMessages((prev) =>
        prev.map((msg, i) =>
          i === index
            ? {
                ...msg,
                feedbackLoading: false,
                feedbackSubmitted: true,
                pendingFeedback: null,
                feedback: rating === "positive" ? "up" : "down",
                feedbackError: null,
              }
            : msg
        )
      );
      showToast("Feedback recorded! Thank you for helping the agent improve.", "success");
    } catch (err) {
      if (
        !isMountedRef.current ||
        activeSessionKeyRef.current !== requestSessionKey
      ) {
        return;
      }
      let errorMsg = err.message || "Failed to submit feedback.";
      if (err.message && err.message.toLowerCase().includes("failed to fetch")) {
        errorMsg = "Cannot connect to backend to record feedback.";
      }
      setMessages((prev) =>
        prev.map((msg, i) =>
          i === index ? { ...msg, feedbackLoading: false, feedbackError: errorMsg } : msg
        )
      );
      showToast(errorMsg, "error");
    }
  };

  const toggleMetaDetails = (index) => {
    setExpandedMetaIndices((prev) => ({
      ...prev,
      [index]: !prev[index],
    }));
  };

  return (
    <ToastContext.Provider value={showToast}>
      <div
        className="max-w-5xl mx-auto flex flex-col h-[calc(100dvh-6.25rem)] md:h-[calc(100dvh-3.5rem)] lg:h-[calc(100dvh-4.25rem)] min-h-[420px]"
        inert={activeModalOpen}
        aria-hidden={activeModalOpen ? "true" : undefined}
      >
        <div className="shrink-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 mb-4 sm:mb-6">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold mb-1 sm:mb-2">
              Chat with Agent
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-slate-400 text-xs sm:text-sm md:text-base">
              <span>Interact with your self-learning agent.</span>
              <span className="text-[11px] sm:text-xs px-2 py-0.5 rounded-md font-mono bg-slate-900 border border-slate-800 text-teal-300">
                User: {userId}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setShowSessionsPanel((prev) => !prev)}
              aria-expanded={showSessionsPanel}
              aria-controls="chat-sessions-panel"
              aria-label="Toggle conversation sessions"
              className={`px-3 py-2 rounded-lg text-xs sm:text-sm font-medium flex items-center gap-1.5 border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 ${
                showSessionsPanel
                  ? "bg-teal-500/15 border-teal-500/40 text-teal-300 hover:bg-teal-500/20"
                  : "bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white border-slate-800 hover:border-slate-700"
              }`}
            >
              <span>
                Sessions{sessions.length > 0 ? ` (${sessions.length})` : ""}
              </span>
            </button>

            <button
              type="button"
              onClick={handleRequestNewChat}
              aria-label="Start new chat session"
              className="px-3 py-2 rounded-lg text-xs sm:text-sm font-medium flex items-center gap-1.5 border transition-colors bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white border-slate-800 hover:border-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
            >
              <span>New Chat</span>
            </button>

            <button
              ref={clearButtonRef}
              type="button"
              onClick={() => setShowClearModal(true)}
              disabled={messages.length === 0 || loading}
              title={
                messages.length === 0
                  ? "No messages to clear"
                  : loading
                  ? "Cannot clear while agent is responding"
                  : "Clear current conversation"
              }
              aria-label="Clear chat conversation"
              className="px-3.5 py-2 rounded-lg text-xs sm:text-sm font-medium flex items-center gap-2 border transition-colors bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white border-slate-800 hover:border-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <svg
                className="w-4 h-4 text-slate-400"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                />
              </svg>
              <span>Clear Chat</span>
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3 sm:gap-4">
          {/* Session History Browser Panel */}
          {showSessionsPanel && (
            <aside
              id="chat-sessions-panel"
              aria-label="Conversation sessions"
              className="w-full lg:w-72 shrink-0 max-h-56 lg:max-h-none bg-slate-900 border border-slate-800 rounded-xl p-3 flex flex-col min-h-0"
            >
              <div className="shrink-0 flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-slate-800">
                <div className="min-w-0">
                  <h2 className="text-xs sm:text-sm font-semibold text-slate-200 truncate">
                    Session History ({userId})
                  </h2>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setSessionsTrigger((n) => n + 1)}
                    disabled={sessionsLoading}
                    aria-label="Refresh sessions"
                    className="px-2 py-1 rounded-md text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                  >
                    {sessionsLoading ? "Loading..." : "Refresh"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSessionsPanel(false)}
                    aria-label="Close sessions panel"
                    className="px-2 py-1 rounded-md text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white border border-slate-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                  >
                    Close
                  </button>
                </div>
              </div>

              {!sessionsLoading &&
                !sessionsError &&
                !sessions.some((s) => s.session_id === sessionId) && (
                  <p className="shrink-0 mb-2 px-2.5 py-1.5 rounded-lg bg-slate-800/60 border border-slate-700/60 text-[11px] text-slate-400">
                    Current chat is unsaved — send a message to save it.
                  </p>
                )}

              <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5">
                {sessionsLoading ? (
                  <div className="py-4 text-center text-xs text-slate-400">
                    Loading sessions...
                  </div>
                ) : sessionsError ? (
                  <div className="rounded-lg bg-rose-950/30 border border-rose-800/40 p-2.5 text-xs text-rose-300 space-y-2">
                    <p>{sessionsError}</p>
                    <button
                      type="button"
                      onClick={() => setSessionsTrigger((n) => n + 1)}
                      className="px-2.5 py-1 rounded bg-rose-900/50 hover:bg-rose-900 border border-rose-700/60 text-rose-100 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                    >
                      Retry Loading Sessions
                    </button>
                  </div>
                ) : sessions.length === 0 ? (
                  <p className="py-4 text-center text-xs text-slate-500">
                    No saved sessions yet for {userId}.
                  </p>
                ) : (
                  sessions.map((s) => {
                    const isCurrent = s.session_id === sessionId;
                    const updatedLabel = formatSessionTimestamp(
                      s.updated_at || s.created_at
                    );
                    const countLabel =
                      typeof s.message_count === "number"
                        ? `${s.message_count} ${
                            s.message_count === 1 ? "message" : "messages"
                          }`
                        : null;

                    return (
                      <div
                        key={s.session_id}
                        data-testid={`session-item-${s.session_id}`}
                        className={`rounded-lg border p-2 flex items-start justify-between gap-2 transition-colors ${
                          isCurrent
                            ? "bg-teal-500/10 border-teal-500/40"
                            : "bg-slate-800/60 border-slate-700/70 hover:border-slate-600"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleSelectSession(s.session_id)}
                          aria-label={`Select session ${s.session_id}`}
                          aria-current={isCurrent ? "true" : undefined}
                          title={s.session_id}
                          className="flex-1 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 rounded"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-medium text-slate-100 font-mono truncate">
                              {formatSessionLabel(s.session_id)}
                            </span>
                            {isCurrent && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-teal-500/20 text-teal-300 border border-teal-500/30 font-semibold">
                                Active
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2">
                            {countLabel && <span>{countLabel}</span>}
                            {updatedLabel && <span>{updatedLabel}</span>}
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setSessionToDelete(s);
                            setSessionDeleteError(null);
                          }}
                          aria-label={`Delete session ${s.session_id}`}
                          title={`Delete session ${s.session_id}`}
                          className="shrink-0 p-1.5 rounded-md text-slate-400 hover:text-rose-300 hover:bg-rose-500/15 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                        >
                          <svg
                            className="w-3.5 h-3.5"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            aria-hidden="true"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth="2"
                              d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                            />
                          </svg>
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </aside>
          )}

          <div className="flex-1 min-w-0 min-h-0 bg-slate-900 border border-slate-800 rounded-xl p-3 sm:p-5 lg:p-6 flex flex-col">
            {/* Messages List */}
            <div className="flex-1 min-h-0 space-y-3 sm:space-y-4 overflow-y-auto">
              {sessionMessagesLoading && messages.length === 0 ? (
                <div className="h-full flex items-center justify-center text-slate-400 text-center px-4 text-sm sm:text-base">
                  Loading conversation...
                </div>
              ) : messages.length === 0 ? (
                <div className="h-full flex items-center justify-center text-slate-500 text-center px-4 text-sm sm:text-base">
                  Start a conversation with your agent...
                </div>
              ) : (
              messages.map((msg, index) => {
                const rawTimestamp =
                  msg.createdAt || msg.timestamp || msg.created_at || msg.time;
                const formattedTime = formatTimestamp(rawTimestamp);

                return (
                  <div
                    key={
                      msg.interactionId ||
                      `${msg.role}-${rawTimestamp || index}-${index}`
                    }
                    className="bg-slate-800 rounded-lg p-3.5 sm:p-4 min-w-0 max-w-full"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 text-xs sm:text-sm text-slate-400">
                      <span className="font-medium truncate">
                        {msg.role === "user" ? "You" : "Agent"}
                      </span>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {msg.role === "assistant" &&
                          typeof msg.clientLatencyMs === "number" && (
                            <span
                              data-testid="chat-response-latency"
                              className="text-[11px] sm:text-xs text-slate-400 bg-slate-900/70 border border-slate-700/70 rounded px-1.5 py-0.5 font-normal shrink-0 whitespace-nowrap"
                              title={`Client round-trip time: ${formatLatencyMs(
                                msg.clientLatencyMs
                              )}${
                                typeof msg.backendLatencyMs === "number"
                                  ? ` | Backend processing: ${formatLatencyMs(
                                      msg.backendLatencyMs
                                    )}`
                                  : ""
                              }`}
                            >
                              Response time: {formatLatencyMs(msg.clientLatencyMs)}
                            </span>
                          )}
                        {formattedTime && (
                          <span className="text-[11px] sm:text-xs text-slate-500 font-normal shrink-0 whitespace-nowrap">
                            {formattedTime}
                          </span>
                        )}
                      </div>
                    </div>

                    {msg.role === "assistant" ? (
                      <>
                        <div className="text-sm sm:text-base leading-relaxed text-slate-200 min-w-0 max-w-full break-words [overflow-wrap:anywhere]">
                          <ReactMarkdown
                            remarkPlugins={[remarkGfm]}
                            components={markdownComponents}
                          >
                            {msg.content}
                          </ReactMarkdown>
                        </div>
                        <RetrievalMetadata
                          memoriesUsed={msg.memoriesUsed}
                          ragChunksUsed={msg.ragChunksUsed}
                          appliedGuidance={msg.appliedGuidance}
                          memoryExtracted={msg.memoryExtracted}
                          metadataUnavailable={Boolean(msg.metadataUnavailable)}
                          isExpanded={Boolean(expandedMetaIndices[index])}
                          onToggle={() => toggleMetaDetails(index)}
                          panelId={`retrieval-meta-${index}`}
                        />
                      </>
                    ) : (
                      <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm sm:text-base leading-relaxed text-slate-200">
                        {msg.content}
                      </div>
                    )}

                {/* Actions for assistant responses */}
                {msg.role === "assistant" && (
                  <div className="mt-3 pt-2 border-t border-slate-700/50 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleCopy(index, msg.content)}
                        title={
                          copiedIndex === index
                            ? "Copied to clipboard"
                            : copyErrorIndex === index
                            ? "Failed to copy"
                            : "Copy response"
                        }
                        aria-label={
                          copiedIndex === index
                            ? "Copied response to clipboard"
                            : copyErrorIndex === index
                            ? "Failed to copy response"
                            : "Copy response to clipboard"
                        }
                        className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900 ${
                          copiedIndex === index
                            ? "bg-teal-500/20 text-teal-300 border-teal-500/40"
                            : copyErrorIndex === index
                            ? "bg-rose-500/20 text-rose-300 border-rose-500/40"
                            : "text-slate-400 hover:text-slate-200 bg-slate-800 hover:bg-slate-700/70 border-slate-700"
                        }`}
                      >
                        {copiedIndex === index ? (
                          <>
                            <svg
                              className="w-3.5 h-3.5 text-teal-400"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                              aria-hidden="true"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth="2"
                                d="M5 13l4 4L19 7"
                              />
                            </svg>
                            <span>Copied!</span>
                          </>
                        ) : copyErrorIndex === index ? (
                          <>
                            <svg
                              className="w-3.5 h-3.5 text-rose-400"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                              aria-hidden="true"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth="2"
                                d="M6 18L18 6M6 6l12 12"
                              />
                            </svg>
                            <span>Failed to copy</span>
                          </>
                        ) : (
                          <>
                            <svg
                              className="w-3.5 h-3.5"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                              aria-hidden="true"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth="2"
                                d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                              />
                            </svg>
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>

                    <div className="flex items-center gap-2 ml-auto">
                      {msg.feedbackSubmitted ? (
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border ${
                            msg.feedback === "up"
                              ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                              : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                          }`}
                        >
                          <svg
                            className="w-3.5 h-3.5"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            aria-hidden="true"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth="2"
                              d="M5 13l4 4L19 7"
                            />
                          </svg>
                          <span>
                            {msg.feedback === "up"
                              ? "Helpful feedback saved"
                              : "Improvement feedback saved"}
                          </span>
                        </span>
                      ) : (
                        <>
                          <span className="sm:hidden">Helpful?</span>
                          <span className="hidden sm:inline">Was this response helpful?</span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleFeedback(index, "up")}
                              disabled={msg.feedbackLoading}
                              title="Helpful"
                              aria-label="Mark response as helpful"
                              aria-pressed={msg.pendingFeedback === "positive"}
                              className={`p-1.5 rounded-md flex items-center gap-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900 disabled:opacity-50 ${
                                msg.pendingFeedback === "positive"
                                  ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/40"
                                  : "text-slate-400 hover:text-slate-200 hover:bg-slate-700/50"
                              }`}
                            >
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
                                  d="M14 10h4.764a2 2 0 011.789 2.894l-3.5 7A2 2 0 0115.263 21h-4.017c-.163 0-.326-.02-.485-.06L7 20m7-10V5a2 2 0 00-2-2h-.095c-.5 0-.905.405-.905.905 0 .714-.211 1.412-.608 2.006L7 11v9m7-10h-2M7 20H5a2 2 0 01-2-2v-6a2 2 0 012-2h2.5"
                                />
                              </svg>
                            </button>

                            <button
                              type="button"
                              onClick={() => handleFeedback(index, "down")}
                              disabled={msg.feedbackLoading}
                              title="Not helpful"
                              aria-label="Mark response as not helpful"
                              aria-pressed={msg.pendingFeedback === "negative"}
                              className={`p-1.5 rounded-md flex items-center gap-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900 disabled:opacity-50 ${
                                msg.pendingFeedback === "negative"
                                  ? "bg-rose-500/20 text-rose-400 border border-rose-500/40"
                                  : "text-slate-400 hover:text-slate-200 hover:bg-slate-700/50"
                              }`}
                            >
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
                                  d="M10 14H5.236a2 2 0 01-1.789-2.894l3.5-7A2 2 0 018.736 3h4.018c.163 0 .326.02.485.06L17 4m-7 10v5a2 2 0 002 2h.096c.5 0 .905-.405.905-.904 0-.715.211-1.413.608-2.008L17 13V4m-7 10h2m5-10h2a2 2 0 012 2v6a2 2 0 01-2 2h-2.5"
                                />
                              </svg>
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {/* Inline Feedback Comment & Submit Panel */}
                {msg.role === "assistant" && msg.pendingFeedback && !msg.feedbackSubmitted && (
                  <div className="mt-2.5 p-3 rounded-lg bg-slate-900/70 border border-slate-700/70 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span
                        className={`font-medium ${
                          msg.pendingFeedback === "positive"
                            ? "text-emerald-300"
                            : "text-rose-300"
                        }`}
                      >
                        {msg.pendingFeedback === "positive"
                          ? "Positive feedback selected"
                          : "Negative feedback selected — describe what went wrong (optional)"}
                      </span>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={msg.feedbackComment || ""}
                        disabled={msg.feedbackLoading}
                        onChange={(e) => handleFeedbackCommentChange(index, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleSubmitFeedback(index);
                          }
                        }}
                        placeholder="Optional comment (e.g., preferred language, missing detail)..."
                        aria-label="Optional feedback comment"
                        className="flex-1 min-w-0 bg-slate-800 border border-slate-700 rounded-md px-3 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-teal-500"
                      />
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleSubmitFeedback(index)}
                          disabled={msg.feedbackLoading}
                          className="px-3 py-1.5 rounded-md text-xs font-semibold bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white transition-colors"
                        >
                          {msg.feedbackLoading ? "Saving..." : "Submit Feedback"}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCancelFeedback(index)}
                          disabled={msg.feedbackLoading}
                          className="px-2.5 py-1.5 rounded-md text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>

                    {msg.feedbackError && (
                      <p className="text-xs text-rose-400">{msg.feedbackError}</p>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}

          {/* Loading Indicator */}
          {loading && (
            <div className="bg-slate-800/80 border border-slate-700/50 rounded-lg p-3.5 sm:p-4">
              <div className="text-xs sm:text-sm text-slate-400 mb-2 flex items-center gap-2">
                <span>Agent</span>
                <span className="inline-block w-2 h-2 rounded-full bg-teal-500 animate-pulse"></span>
              </div>
              <div className="flex items-center gap-2 text-slate-400 text-xs sm:text-sm">
                <svg
                  className="animate-spin h-4 w-4 text-teal-400"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  ></circle>
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  ></path>
                </svg>
                <span>Agent is thinking...</span>
              </div>
            </div>
          )}

          {/* Auto-scroll target */}
          <div ref={messagesEndRef} />
        </div>

        {/* Error Banner */}
        {error && (
          <div className="shrink-0 mt-3 sm:mt-4 bg-rose-950/40 border border-rose-800/60 rounded-lg px-3.5 py-2.5 sm:px-4 sm:py-3 flex items-start justify-between gap-3 text-xs sm:text-sm text-rose-200">
            <div className="flex items-start gap-2.5 min-w-0">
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
              <div className="min-w-0 break-words">
                <span className="font-semibold text-rose-300">Request Failed:</span>{" "}
                {error}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss error notification"
              className="shrink-0 text-rose-400 hover:text-rose-200 text-xs px-2 py-0.5 rounded hover:bg-rose-900/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Input Bar */}
        <div className="shrink-0 mt-3 sm:mt-4 pt-3 border-t border-slate-800/70">
          {/* Retrieval Context Controls */}
          <div
            className="flex flex-wrap items-center gap-2 mb-2"
            role="group"
            aria-label="Response context controls"
          >
            <button
              type="button"
              onClick={handleToggleRag}
              aria-pressed={useRag}
              title="Search uploaded documents and knowledge base context before answering"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                useRag
                  ? "bg-teal-500/15 border-teal-500/40 text-teal-300 hover:bg-teal-500/20"
                  : "bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200 hover:border-slate-600"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  useRag ? "bg-teal-400" : "bg-slate-500"
                }`}
                aria-hidden="true"
              />
              <span>Knowledge Docs (RAG): {useRag ? "On" : "Off"}</span>
            </button>

            <button
              type="button"
              onClick={handleToggleMemory}
              aria-pressed={useMemory}
              title="Recall saved user memories and past preferences when answering"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                useMemory
                  ? "bg-teal-500/15 border-teal-500/40 text-teal-300 hover:bg-teal-500/20"
                  : "bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200 hover:border-slate-600"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  useMemory ? "bg-teal-400" : "bg-slate-500"
                }`}
                aria-hidden="true"
              />
              <span>Memory Context: {useMemory ? "On" : "Off"}</span>
            </button>

            <span className="hidden sm:inline text-[11px] text-slate-500">
              Controls what context the agent uses for your next reply
            </span>
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-end gap-2 sm:gap-3">
            <textarea
              ref={inputRef}
              value={message}
              disabled={loading}
              rows={Math.min(5, Math.max(1, message.split("\n").length))}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (!loading && message.trim()) {
                    sendMessage();
                  }
                }
              }}
              placeholder={
                loading
                  ? "Waiting for agent..."
                  : "Ask your agent something..."
              }
              aria-label="Chat message input"
              className="flex-1 min-w-[160px] bg-slate-800 border border-slate-700 rounded-lg px-3 py-2.5 sm:px-4 sm:py-3 outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:border-transparent disabled:opacity-60 disabled:cursor-not-allowed text-white placeholder-slate-500 text-sm sm:text-base resize-none min-h-[44px] sm:min-h-[48px] max-h-36 leading-relaxed"
            />

            <div className="flex items-center justify-end gap-2 shrink-0 ml-auto">
              {loading && (
                <button
                  type="button"
                  onClick={handleStopGenerating}
                  aria-label="Stop generating"
                  className="h-[44px] sm:h-[48px] bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/50 text-amber-200 px-3 sm:px-4 rounded-lg font-medium flex items-center justify-center gap-1.5 transition-colors shrink-0 text-xs sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-sm bg-amber-300 shrink-0"
                    aria-hidden="true"
                  />
                  <span>Stop Generating</span>
                </button>
              )}

              <button
                type="button"
                onClick={sendMessage}
                disabled={loading || !message.trim()}
                aria-label="Send message"
                className="h-[44px] sm:h-[48px] bg-teal-600 hover:bg-teal-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed px-4 sm:px-6 rounded-lg font-semibold flex items-center justify-center gap-2 transition-colors shrink-0 text-sm sm:text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
              >
                {loading ? (
                  <>
                    <svg
                      className="animate-spin h-4 w-4 text-slate-400"
                      viewBox="0 0 24 24"
                      fill="none"
                      aria-hidden="true"
                    >
                      <circle
                        className="opacity-25"
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                      ></circle>
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                      ></path>
                    </svg>
                    <span className="hidden sm:inline">Sending...</span>
                  </>
                ) : (
                  <span>Send</span>
                )}
              </button>
            </div>
          </div>
          <p className="hidden sm:block text-[11px] text-slate-500 mt-1.5">
            Press Enter to send, Shift + Enter for new line
          </p>
        </div>
        </div>
      </div>
      </div>

      {/* Clear Chat Confirmation Modal */}
      {showClearModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-dialog-title"
          aria-describedby="clear-dialog-description"
        >
          {/* Backdrop click to cancel */}
          <div
            className="fixed inset-0"
            onClick={handleCancelClear}
            aria-hidden="true"
          />

          <div
            ref={dialogRef}
            className="relative w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto bg-slate-900 border border-slate-700/80 rounded-xl p-5 sm:p-6 shadow-2xl z-10 modal-fade-in"
          >
            <div className="flex items-start gap-3 sm:gap-3.5 mb-4">
              <div
                className="p-2.5 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 shrink-0"
                aria-hidden="true"
              >
                <svg
                  className="w-5 h-5 sm:w-6 sm:h-6"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                  />
                </svg>
              </div>
              <div className="min-w-0">
                <h2
                  id="clear-dialog-title"
                  className="text-base sm:text-lg font-semibold text-white"
                >
                  Clear Conversation?
                </h2>
                <p
                  id="clear-dialog-description"
                  className="text-xs sm:text-sm text-slate-400 mt-1 leading-relaxed"
                >
                  Are you sure you want to clear the current chat? All messages in this session will be removed from your screen. This will not delete saved memories or backend history.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5 sm:gap-3 mt-5 sm:mt-6 pt-4 border-t border-slate-800">
              <button
                ref={cancelButtonRef}
                type="button"
                onClick={handleCancelClear}
                className="px-4 py-2 rounded-lg text-sm font-medium text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700/80 border border-slate-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmClear}
                className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-rose-600 hover:bg-rose-500 transition-colors shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
              >
                Clear Chat
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Session Confirmation Modal */}
      {sessionToDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-session-dialog-title"
          aria-describedby="delete-session-dialog-description"
        >
          <div
            className="fixed inset-0"
            onClick={handleCancelDeleteSession}
            aria-hidden="true"
          />

          <div
            ref={dialogRef}
            className="relative w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto bg-slate-900 border border-slate-700/80 rounded-xl p-5 sm:p-6 shadow-2xl z-10 modal-fade-in"
          >
            <h2
              id="delete-session-dialog-title"
              className="text-base sm:text-lg font-semibold text-white"
            >
              Delete Conversation Session?
            </h2>
            <p
              id="delete-session-dialog-description"
              className="text-xs sm:text-sm text-slate-400 mt-1.5 leading-relaxed"
            >
              This permanently removes session{" "}
              <span className="font-mono text-slate-200 break-all">
                {sessionToDelete.session_id}
              </span>{" "}
              and its messages from the server. Saved long-term user memories will not be deleted.
            </p>

            {sessionDeleteError && (
              <p className="mt-3 text-xs text-rose-300 bg-rose-950/30 border border-rose-800/40 rounded-lg px-3 py-2">
                {sessionDeleteError}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2.5 sm:gap-3 mt-5 pt-4 border-t border-slate-800">
              <button
                ref={cancelButtonRef}
                type="button"
                onClick={handleCancelDeleteSession}
                disabled={deletingSession}
                className="px-4 py-2 rounded-lg text-sm font-medium text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700/80 border border-slate-700 disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteSession}
                disabled={deletingSession}
                className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-rose-600 hover:bg-rose-500 disabled:opacity-50 transition-colors shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
              >
                {deletingSession ? "Deleting..." : "Delete Session"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Unsaved Draft Warning Modal */}
      {pendingDraftAction && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="draft-warning-dialog-title"
          aria-describedby="draft-warning-dialog-description"
        >
          <div
            className="fixed inset-0"
            onClick={handleCancelDraftAction}
            aria-hidden="true"
          />

          <div
            ref={dialogRef}
            className="relative w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto bg-slate-900 border border-slate-700/80 rounded-xl p-5 sm:p-6 shadow-2xl z-10 modal-fade-in"
          >
            <h2
              id="draft-warning-dialog-title"
              className="text-base sm:text-lg font-semibold text-white"
            >
              Discard Unsent Draft?
            </h2>
            <p
              id="draft-warning-dialog-description"
              className="text-xs sm:text-sm text-slate-400 mt-1.5 leading-relaxed"
            >
              You have an unsent message in the chat input. Switching{" "}
              {pendingDraftAction.type === "new_chat"
                ? "to a new chat"
                : "to another session"}{" "}
              will discard this unsent draft.
            </p>

            <div className="flex flex-wrap items-center justify-end gap-2.5 sm:gap-3 mt-5 pt-4 border-t border-slate-800">
              <button
                ref={cancelButtonRef}
                type="button"
                onClick={handleCancelDraftAction}
                className="px-4 py-2 rounded-lg text-sm font-medium text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700/80 border border-slate-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
              >
                Keep Draft
              </button>
              <button
                type="button"
                onClick={handleConfirmDraftAction}
                className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-amber-600 hover:bg-amber-500 transition-colors shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
              >
                {pendingDraftAction.type === "new_chat"
                  ? "Discard Draft & Start New"
                  : "Discard Draft & Switch"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          className="fixed bottom-4 left-4 right-4 sm:left-auto sm:bottom-6 sm:right-6 z-50 sm:w-auto sm:max-w-sm max-w-[calc(100vw-2rem)] pointer-events-auto"
          role={toast.type === "error" ? "alert" : "status"}
          aria-live={toast.type === "error" ? "assertive" : "polite"}
        >
          <div
            className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl shadow-2xl border transition-all duration-300 backdrop-blur-md ${
              toast.type === "success"
                ? "bg-slate-900/95 border-emerald-500/40 text-slate-100"
                : toast.type === "error"
                ? "bg-slate-900/95 border-rose-500/40 text-slate-100"
                : "bg-slate-900/95 border-teal-500/40 text-slate-100"
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="shrink-0">
                {toast.type === "success" ? (
                  <div className="w-7 h-7 rounded-full bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
                    <svg
                      className="w-4 h-4"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="2"
                        d="M5 13l4 4L19 7"
                      />
                    </svg>
                  </div>
                ) : toast.type === "error" ? (
                  <div className="w-7 h-7 rounded-full bg-rose-500/20 border border-rose-500/40 flex items-center justify-center text-rose-400">
                    <svg
                      className="w-4 h-4"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="2"
                        d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                      />
                    </svg>
                  </div>
                ) : (
                  <div className="w-7 h-7 rounded-full bg-teal-500/20 border border-teal-500/40 flex items-center justify-center text-teal-400">
                    <svg
                      className="w-4 h-4"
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
                  </div>
                )}
              </span>

              <div className="text-xs sm:text-sm font-medium leading-snug min-w-0 break-words">
                {toast.message}
              </div>
            </div>

            <button
              type="button"
              onClick={dismissToast}
              className="text-slate-400 hover:text-slate-200 p-1 rounded-md hover:bg-slate-800 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
              title="Dismiss notification"
              aria-label="Dismiss notification"
            >
              <svg
                className="w-4 h-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          </div>
        </div>
      )}
    </ToastContext.Provider>
  );
}

export default Chat;