import { useState, useEffect, useRef, useCallback, createContext, useContext } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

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

function getInitialSessionId() {
  try {
    const saved = localStorage.getItem("agent_active_session_id");
    if (saved && saved.trim()) return saved.trim();
    const fresh = generateSessionId();
    localStorage.setItem("agent_active_session_id", fresh);
    return fresh;
  } catch {
    return generateSessionId();
  }
}

function Chat() {
  const [sessionId, setSessionId] = useState(getInitialSessionId);
  const [message, setMessage] = useState("");
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [expandedContextMap, setExpandedContextMap] = useState({});

  const [copiedIndex, setCopiedIndex] = useState(null);
  const [copyErrorIndex, setCopyErrorIndex] = useState(null);
  const [showClearModal, setShowClearModal] = useState(false);
  const [toast, setToast] = useState(null);

  const messagesEndRef = useRef(null);
  const copyTimeoutRef = useRef(null);
  const toastTimeoutRef = useRef(null);
  const toastIdRef = useRef(0);
  const clearButtonRef = useRef(null);
  const dialogRef = useRef(null);
  const cancelButtonRef = useRef(null);
  const previouslyFocusedElementRef = useRef(null);
  const inputRef = useRef(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, loading]);

  useEffect(() => {
    let ignore = false;
    async function loadPersistedSession() {
      try {
        const res = await fetch(
          `http://127.0.0.1:8000/sessions/demo_user/${encodeURIComponent(sessionId)}`
        );
        if (!res.ok) return;
        const data = await res.json();
        if (!ignore && Array.isArray(data.messages) && data.messages.length > 0) {
          setMessages((prev) =>
            prev.length === 0
              ? data.messages.map((m) => ({
                  role: m.role,
                  content: m.content,
                  feedbackSubmitted: false,
                  memoriesUsed: [],
                  ragChunksUsed: [],
                  appliedGuidance: [],
                }))
              : prev
          );
        }
      } catch {
        // Backend offline; keep clean empty state
      }
    }
    loadPersistedSession();
    return () => {
      ignore = true;
    };
  }, [sessionId]);

  useEffect(() => {
    return () => {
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

  // Modal focus management: focus into dialog on open, restore focus on close
  useEffect(() => {
    if (showClearModal) {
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
  }, [showClearModal]);

  // Modal keyboard navigation: Escape to close, Tab focus trapping
  useEffect(() => {
    if (!showClearModal) return;

    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        setShowClearModal(false);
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
  }, [showClearModal]);

  const handleCancelClear = () => {
    setShowClearModal(false);
  };

  const handleConfirmClear = () => {
    if (copyTimeoutRef.current) {
      clearTimeout(copyTimeoutRef.current);
    }
    const nextSession = generateSessionId();
    try {
      localStorage.setItem("agent_active_session_id", nextSession);
    } catch {
      // Ignore storage failures
    }
    setMessages([]);
    setExpandedContextMap({});
    setSessionId(nextSession);
    setCopiedIndex(null);
    setCopyErrorIndex(null);
    setError(null);
    setLoading(false);
    setShowClearModal(false);
    showToast("Started a new conversation session", "info");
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

    try {
      const response = await fetch("http://127.0.0.1:8000/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          user_id: "demo_user",
          session_id: sessionId,
          message: userMessage,
        }),
      });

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
          // Ignore JSON parsing errors for error response
        }
        throw new Error(errorDetail);
      }

      const data = await response.json();

      // Safely persist completed interaction count in localStorage
      try {
        const raw = localStorage.getItem("agent_completed_interactions");
        const count = parseInt(raw, 10);
        const nextCount = isNaN(count) ? 1 : count + 1;
        localStorage.setItem("agent_completed_interactions", String(nextCount));
      } catch (storageErr) {
        console.warn("Could not persist interaction count to localStorage:", storageErr);
      }

      const assistantTimestamp = new Date().toISOString();

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: data.response,
          interactionId: data.interaction_id || null,
          userQuery: userMessage,
          memoriesUsed: Array.isArray(data.memories_used) ? data.memories_used : [],
          ragChunksUsed: Array.isArray(data.rag_chunks_used) ? data.rag_chunks_used : [],
          appliedGuidance: Array.isArray(data.applied_guidance) ? data.applied_guidance : [],
          feedback: null,
          pendingFeedback: null,
          feedbackComment: "",
          feedbackSubmitted: false,
          feedbackLoading: false,
          feedbackError: null,
          createdAt: assistantTimestamp,
        },
      ]);
    } catch (err) {
      console.error("Chat error:", err);
      let errorMessage = err.message || "Unable to connect to the agent backend.";
      if (err.message && err.message.toLowerCase().includes("failed to fetch")) {
        errorMessage =
          "Cannot connect to the AI backend. Please make sure the backend server is running.";
      }
      setError(errorMessage);
    } finally {
      setLoading(false);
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

    setMessages((prev) =>
      prev.map((msg, i) =>
        i === index ? { ...msg, feedbackLoading: true, feedbackError: null } : msg
      )
    );

    try {
      const res = await fetch("http://127.0.0.1:8000/feedback", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          interaction_id: targetMsg.interactionId || undefined,
          query: targetMsg.userQuery || "Chat query",
          response: targetMsg.content,
          rating,
          comment: comment || undefined,
          user_id: "demo_user",
          session_id: sessionId,
        }),
      });

      if (!res.ok) {
        let errorDetail = `Backend returned status ${res.status}`;
        try {
          const errData = await res.json();
          if (errData?.detail) {
            errorDetail =
              typeof errData.detail === "string"
                ? errData.detail
                : JSON.stringify(errData.detail);
          }
        } catch {
          // Ignore JSON parse error
        }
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
        throw new Error(errorDetail);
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

  return (
    <ToastContext.Provider value={showToast}>
      <div
        className="max-w-5xl mx-auto flex flex-col h-[calc(100dvh-6.25rem)] md:h-[calc(100dvh-3.5rem)] lg:h-[calc(100dvh-4.25rem)] min-h-[420px]"
        inert={showClearModal ? "" : undefined}
        aria-hidden={showClearModal ? "true" : undefined}
      >
        <div className="shrink-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 mb-4 sm:mb-6">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold mb-1 sm:mb-2">
              Chat with Agent
            </h1>
            <p className="text-slate-400 text-xs sm:text-sm md:text-base">
              Interact with your self-learning agent.
            </p>
          </div>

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
            className="shrink-0 self-start sm:self-auto px-3.5 py-2 rounded-lg text-xs sm:text-sm font-medium flex items-center gap-2 border transition-colors bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white border-slate-800 hover:border-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 disabled:opacity-40 disabled:cursor-not-allowed"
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

        <div className="flex-1 min-h-0 bg-slate-900 border border-slate-800 rounded-xl p-3 sm:p-5 lg:p-6 flex flex-col">
          {/* Messages List */}
          <div className="flex-1 min-h-0 space-y-3 sm:space-y-4 overflow-y-auto">
            {messages.length === 0 ? (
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
                    key={index}
                    className="bg-slate-800 rounded-lg p-3.5 sm:p-4 min-w-0 max-w-full"
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5 text-xs sm:text-sm text-slate-400">
                      <span className="font-medium truncate">
                        {msg.role === "user" ? "You" : "Agent"}
                      </span>
                      {formattedTime && (
                        <span className="text-[11px] sm:text-xs text-slate-500 font-normal shrink-0 whitespace-nowrap">
                          {formattedTime}
                        </span>
                      )}
                    </div>

                    {msg.role === "assistant" ? (
                      <div className="text-sm sm:text-base leading-relaxed text-slate-200 min-w-0 max-w-full break-words [overflow-wrap:anywhere]">
                        <ReactMarkdown
                          remarkPlugins={[remarkGfm]}
                          components={markdownComponents}
                        >
                          {msg.content}
                        </ReactMarkdown>
                      </div>
                    ) : (
                      <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm sm:text-base leading-relaxed text-slate-200">
                        {msg.content}
                      </div>
                    )}

                    {/* Applied Memories, Guidelines & RAG Visibility */}
                    {msg.role === "assistant" &&
                      ((msg.memoriesUsed && msg.memoriesUsed.length > 0) ||
                        (msg.appliedGuidance && msg.appliedGuidance.length > 0) ||
                        (msg.ragChunksUsed && msg.ragChunksUsed.length > 0)) && (
                        <div className="mt-3 pt-2 border-t border-slate-700/40 text-[11px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {msg.memoriesUsed?.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedContextMap((prev) => ({
                                    ...prev,
                                    [index]: !prev[index],
                                  }))
                                }
                                className="px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-300 border border-purple-500/30 hover:bg-purple-500/25 transition-colors"
                              >
                                Memories Applied ({msg.memoriesUsed.length})
                              </button>
                            )}
                            {msg.appliedGuidance?.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedContextMap((prev) => ({
                                    ...prev,
                                    [index]: !prev[index],
                                  }))
                                }
                                className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 transition-colors"
                              >
                                Learned Guidelines ({msg.appliedGuidance.length})
                              </button>
                            )}
                            {msg.ragChunksUsed?.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedContextMap((prev) => ({
                                    ...prev,
                                    [index]: !prev[index],
                                  }))
                                }
                                className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 hover:bg-cyan-500/25 transition-colors"
                              >
                                RAG Context ({msg.ragChunksUsed.length})
                              </button>
                            )}
                          </div>

                          {expandedContextMap[index] && (
                            <div className="mt-2 rounded-lg bg-slate-900/70 border border-slate-700/60 p-2.5 space-y-2 text-xs text-slate-300">
                              {msg.memoriesUsed?.length > 0 && (
                                <div>
                                  <p className="font-semibold text-purple-300 mb-0.5">Applied Memories:</p>
                                  <ul className="list-disc list-inside space-y-0.5 text-slate-300">
                                    {msg.memoriesUsed.map((m, mi) => (
                                      <li key={mi}>{m}</li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                              {msg.appliedGuidance?.length > 0 && (
                                <div>
                                  <p className="font-semibold text-emerald-300 mb-0.5">Applied Behavioral Guidelines:</p>
                                  <ul className="list-disc list-inside space-y-0.5 text-slate-300">
                                    {msg.appliedGuidance.map((g, gi) => (
                                      <li key={gi}>{g}</li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                              {msg.ragChunksUsed?.length > 0 && (
                                <div>
                                  <p className="font-semibold text-cyan-300 mb-0.5">Retrieved RAG Snippets:</p>
                                  <ul className="list-disc list-inside space-y-0.5 text-slate-400">
                                    {msg.ragChunksUsed.map((r, ri) => (
                                      <li key={ri}>{r}</li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                            </div>
                          )}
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
          <div className="flex items-end gap-2 sm:gap-3">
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
              className="flex-1 min-w-0 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2.5 sm:px-4 sm:py-3 outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:border-transparent disabled:opacity-60 disabled:cursor-not-allowed text-white placeholder-slate-500 text-sm sm:text-base resize-none min-h-[44px] sm:min-h-[48px] max-h-36 leading-relaxed"
            />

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
          <p className="hidden sm:block text-[11px] text-slate-500 mt-1.5">
            Press Enter to send, Shift + Enter for new line
          </p>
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
            className="relative w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto bg-slate-900 border border-slate-700/80 rounded-xl p-5 sm:p-6 shadow-2xl z-10 animate-in fade-in duration-150"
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